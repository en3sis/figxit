import AppKit

final class PopupPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

enum IconStore {
    static let glyphBox: CGFloat = 13
    private static var cache: [String: NSImage] = [:]
    private static var inked: [String: NSImage] = [:]
    private static let directory: URL? = {
        if let override = ProcessInfo.processInfo.environment["FIGXIT_ICONS"] {
            return URL(fileURLWithPath: override)
        }
        return Bundle.main.resourceURL?.appendingPathComponent("icons")
    }()

    static func color(hex: String?) -> NSColor {
        guard let hex = hex, hex.count == 6, let value = UInt32(hex, radix: 16) else { return .systemGray }
        return NSColor(
            srgbRed: CGFloat((value >> 16) & 0xFF) / 255,
            green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255,
            alpha: 1
        )
    }

    static func luminance(_ color: NSColor) -> CGFloat {
        guard let c = color.usingColorSpace(.sRGB) else { return 0 }
        return 0.2126 * c.redComponent + 0.7152 * c.greenComponent + 0.0722 * c.blueComponent
    }

    static func glyph(_ name: String) -> NSImage? {
        if let hit = cache[name] { return hit }
        var image: NSImage?
        if name.hasPrefix("sf:") {
            image = symbol(String(name.dropFirst(3)))
        } else if name.range(of: "^brand:[a-z0-9-]+$", options: .regularExpression) != nil, let directory = directory,
                  let svg = NSImage(contentsOf: directory.appendingPathComponent(String(name.dropFirst(6)) + ".svg")) {
            let scale = glyphBox / max(svg.size.width, svg.size.height, 1)
            svg.size = NSSize(width: (svg.size.width * scale).rounded(), height: (svg.size.height * scale).rounded())
            image = svg
        }
        cache[name] = image
        return image
    }

    static func symbol(_ name: String) -> NSImage? {
        func sized(_ points: CGFloat) -> NSImage? {
            NSImage(systemSymbolName: name, accessibilityDescription: nil)?
                .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: points, weight: .semibold))
        }
        guard let natural = sized(11) else { return nil }
        return sized(11 * glyphBox / max(natural.size.width, natural.size.height, 1)) ?? natural
    }

    static func inked(_ name: String, dark: Bool) -> NSImage? {
        let key = "\(name)|\(dark)"
        if let hit = inked[key] { return hit }
        guard let glyph = glyph(name) else { return nil }
        let image = tinted(glyph, color: dark ? NSColor.black.withAlphaComponent(0.85) : .white)
        inked[key] = image
        return image
    }

    static func tinted(_ image: NSImage, color: NSColor) -> NSImage {
        NSImage(size: image.size, flipped: false) { rect in
            image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1)
            color.set()
            rect.fill(using: .sourceIn)
            return true
        }
    }
}

struct ListMetrics {
    let rowHeight: CGFloat
    let inset: CGFloat
    let tile: CGFloat
    let tileRadius: CGFloat
    let tileX: CGFloat
    let labelOffset: CGFloat
    let rowRadius: CGFloat
    let minWidth: CGFloat
    let detailGap: CGFloat
    let corner: CGFloat
    let labelFont: NSFont
    let detailFont: NSFont

    static let regular = ListMetrics(
        rowHeight: 28, inset: 5, tile: 20, tileRadius: 5.5, tileX: 7, labelOffset: 36, rowRadius: 6,
        minWidth: 260, detailGap: 16, corner: 12,
        labelFont: .monospacedSystemFont(ofSize: 13, weight: .medium),
        detailFont: .systemFont(ofSize: 12)
    )

    static let compact = ListMetrics(
        rowHeight: 20, inset: 3, tile: 15, tileRadius: 4, tileX: 4, labelOffset: 25, rowRadius: 4,
        minWidth: 180, detailGap: 10, corner: 8,
        labelFont: .monospacedSystemFont(ofSize: 11.5, weight: .medium),
        detailFont: .systemFont(ofSize: 10.5)
    )

    static var current: ListMetrics { Config.on("compact") ? compact : regular }
}

enum PopupTheme: String, CaseIterable {
    case system, light, dark

    static var current: PopupTheme {
        Config.value("popup-theme").flatMap(PopupTheme.init(rawValue:)) ?? .system
    }

    var appearance: NSAppearance? {
        switch self {
        case .system: return nil
        case .light: return NSAppearance(named: .aqua)
        case .dark: return NSAppearance(named: .darkAqua)
        }
    }
}

struct Rows {
    var items: [Item]
    var longest: String?
    let note: String?
    var selected: Int
    var first: Int
    let total: Int
    var fixed = false
}

final class ListView: NSView {
    static let maxWidth: CGFloat = 580
    static let detailColor = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            ? NSColor(white: 1, alpha: 0.5)
            : .secondaryLabelColor
    }
    var background: NSColor?
    var metrics = ListMetrics.current

    var items: [Item] = []
    var note: String?
    var selected = 0
    var first = 0
    var total = 0
    var column: CGFloat = 0
    static let detailMinimum: CGFloat = 80
    static let actionPadding: CGFloat = 10
    static let columnShare: CGFloat = 0.45
    static let highlight = NSColor(name: nil) { appearance in
        let accent = NSColor.controlAccentColor
        let dark = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        return !dark && needsDarkInk(accent) ? .labelColor : accent
    }

    override var isFlipped: Bool { true }

    func fill(_ rows: Rows, column: CGFloat) {
        items = rows.items
        note = rows.note
        first = rows.first
        total = rows.total
        selected = rows.selected < 0 ? -1 : min(rows.selected, items.count - 1)
        self.column = column
    }

    static func needsDarkInk(_ color: NSColor) -> Bool {
        IconStore.luminance(color) > 0.72
    }

    private static func measure(_ text: String, _ font: NSFont) -> CGFloat {
        (text as NSString).size(withAttributes: [.font: font]).width.rounded(.up)
    }

    static func nameRoom(_ m: ListMetrics) -> CGFloat {
        maxWidth - 2 * m.inset - m.labelOffset - 10
    }

    static func column(for items: [Item], longest: String? = nil, metrics m: ListMetrics) -> CGFloat {
        let names = longest.map { [$0] } ?? items.map(\.label)
        return min(names.map { measure($0, m.labelFont) }.max() ?? 0, nameRoom(m) * columnShare)
    }

    static func detailSpan(_ item: Item, column: CGFloat, whole: Bool = false, room: CGFloat, metrics m: ListMetrics) -> (start: CGFloat, width: CGFloat)? {
        guard let text = item.detail, !text.isEmpty else { return nil }
        let start = (whole ? max(column, measure(item.label, m.labelFont)) : column) + m.detailGap
        let full = measure(text, m.detailFont)
        return room - start >= min(full, detailMinimum) ? (start, min(full, room - start)) : nil
    }

    private static func actionFont(_ m: ListMetrics) -> NSFont {
        .systemFont(ofSize: m.detailFont.pointSize, weight: .semibold)
    }

    static func actionWidth(_ item: Item, metrics m: ListMetrics) -> CGFloat {
        guard let action = item.action, !action.isEmpty else { return 0 }
        return measure(action, actionFont(m)) + 2 * actionPadding
    }

    static func ending(_ item: Item, room: CGFloat, metrics m: ListMetrics) -> CGFloat {
        let width = actionWidth(item, metrics: m)
        guard width > 0 else { return 0 }
        let taken = width - 10 + m.detailGap
        return measure(item.label, m.labelFont) + taken <= room ? taken : 0
    }

    static func hasFooter(items: [Item], note: String?, total: Int) -> Bool {
        note != nil || total > items.count
    }

    static func size(for items: [Item], note: String? = nil, total: Int = 0, column: CGFloat? = nil, metrics m: ListMetrics = .current) -> NSSize {
        let column = column ?? Self.column(for: items, metrics: m)
        let row = items.map { item -> CGFloat in
            let text = max(detailSpan(item, column: column, room: nameRoom(m), metrics: m).map { $0.start + $0.width } ?? 0, min(measure(item.label, m.labelFont), nameRoom(m)))
            return text + ending(item, room: nameRoom(m), metrics: m)
        }.max() ?? 0
        let counter = total > items.count ? measure("\(total)/\(total)", m.detailFont) + m.detailGap : 0
        let footer = (note.map { measure($0, m.detailFont) } ?? 0) + counter
        let width = min(max(max(row, footer) + 2 * m.inset + m.labelOffset + 14, m.minWidth), maxWidth)
        return NSSize(width: width, height: height(for: items, note: note, total: total, metrics: m))
    }

    static func height(for items: [Item], note: String?, total: Int, metrics m: ListMetrics) -> CGFloat {
        let headers = CGFloat(headed(items).filter { $0 }.count) * headerHeight(m)
        let bottom = hasFooter(items: items, note: note, total: total) ? footerHeight(m) : 0
        return CGFloat(items.count) * m.rowHeight + headers + 2 * m.inset + bottom
    }

    static func headed(_ items: [Item]) -> [Bool] {
        items.indices.map { index in
            guard let group = items[index].group, !group.isEmpty else { return false }
            return index == 0 || items[index - 1].group != group
        }
    }

    static func headerHeight(_ m: ListMetrics) -> CGFloat {
        (m.rowHeight * 0.8).rounded()
    }

    private func top(_ index: Int) -> CGFloat {
        let headers = Self.headed(items).prefix(index + 1).filter { $0 }.count
        return metrics.inset + CGFloat(index) * metrics.rowHeight + CGFloat(headers) * Self.headerHeight(metrics)
    }

    private func drawHeader(_ group: String, above row: NSRect) {
        let font = NSFont.systemFont(ofSize: metrics.detailFont.pointSize - 1, weight: .medium)
        let label = NSAttributedString(string: group, attributes: [.font: font, .foregroundColor: Self.detailColor])
        let size = label.size()
        let height = Self.headerHeight(metrics)
        let x = row.minX + metrics.tileX
        let y = row.minY - height + (height - size.height) / 2 + 2
        let room = row.maxX - 8 - x
        label.draw(with: NSRect(x: x, y: y, width: room, height: size.height), options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
        let end = x + min(size.width, room) + 8
        guard end < row.maxX - 8 else { return }
        NSColor.separatorColor.setFill()
        NSRect(x: end, y: (y + size.height / 2).rounded() + 0.5, width: row.maxX - 8 - end, height: 0.5).fill()
    }

    static func footerHeight(_ m: ListMetrics) -> CGFloat {
        (m.rowHeight * 0.85).rounded()
    }

    private var footerRect: NSRect {
        let top = (items.isEmpty ? metrics.inset : rowRect(items.count - 1).maxY) + metrics.inset / 2
        return NSRect(x: 0, y: top, width: bounds.width, height: metrics.inset / 2 + Self.footerHeight(metrics))
    }

    private static func draw(_ text: NSAttributedString, in rect: NSRect, cut: NSLineBreakMode) {
        let line = NSMutableAttributedString(attributedString: text)
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = cut
        line.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: line.length))
        let height = line.size().height
        line.draw(in: NSRect(x: rect.minX, y: rect.midY - height / 2, width: rect.width, height: height))
    }

    private func drawFooter() {
        let footer = footerRect
        NSColor.separatorColor.setFill()
        NSRect(x: metrics.inset + 6, y: footer.minY, width: bounds.width - 2 * metrics.inset - 12, height: 0.5).fill()
        let line = NSRect(x: 0, y: footer.minY + metrics.inset / 2, width: bounds.width, height: Self.footerHeight(metrics))
        let attributes: [NSAttributedString.Key: Any] = [.font: metrics.detailFont, .foregroundColor: Self.detailColor]
        var right = bounds.width - metrics.inset - 10
        if total > items.count {
            let text = selected < 0 ? "\(total)" : "\(first + selected + 1)/\(total)"
            let counter = NSAttributedString(string: text, attributes: attributes)
            let width = counter.size().width.rounded(.up)
            Self.draw(counter, in: NSRect(x: right - width, y: line.minY, width: width, height: line.height), cut: .byClipping)
            right -= width + metrics.detailGap
        }
        guard let note = note else { return }
        let config = NSImage.SymbolConfiguration(pointSize: metrics.detailFont.pointSize, weight: .medium)
            .applying(NSImage.SymbolConfiguration(paletteColors: [Self.detailColor]))
        if let symbol = NSImage(systemSymbolName: "exclamationmark.circle", accessibilityDescription: nil)?.withSymbolConfiguration(config) {
            let x = metrics.inset + metrics.tileX + (metrics.tile - symbol.size.width) / 2
            symbol.draw(in: NSRect(x: x, y: line.midY - symbol.size.height / 2, width: symbol.size.width, height: symbol.size.height),
                        from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        let x = metrics.inset + metrics.labelOffset
        Self.draw(NSAttributedString(string: note, attributes: attributes), in: NSRect(x: x, y: line.minY, width: right - x, height: line.height), cut: .byTruncatingTail)
    }

    private func name(_ item: Item, ink: NSColor, active: Bool) -> NSAttributedString {
        let text = NSMutableAttributedString(string: item.label, attributes: [.font: metrics.labelFont, .foregroundColor: ink])
        guard let hits = item.hits, !hits.isEmpty else { return text }
        let bold = NSFont.monospacedSystemFont(ofSize: metrics.labelFont.pointSize, weight: .bold)
        let marked = Set(hits)
        for (at, index) in item.label.unicodeScalars.indices.enumerated() where marked.contains(at) {
            let end = item.label.unicodeScalars.index(after: index)
            text.addAttributes([.font: bold, .foregroundColor: active ? ink : Self.highlight], range: NSRange(index..<end, in: item.label))
        }
        return text
    }

    private func drawAction(_ item: Item, in row: NSRect, ink: NSColor) {
        guard let action = item.action else { return }
        let width = Self.actionWidth(item, metrics: metrics)
        let end = NSRect(x: row.maxX - width, y: row.minY, width: width, height: row.height)
        let accent = NSColor.controlAccentColor
        NSGraphicsContext.saveGraphicsState()
        NSBezierPath(roundedRect: row, xRadius: metrics.rowRadius, yRadius: metrics.rowRadius).addClip()
        (item.tint == "D70015" ? accent.blended(withFraction: 0.5, of: IconStore.color(hex: item.tint)) : accent.blended(withFraction: 0.2, of: .black))?.setFill()
        end.fill()
        NSGraphicsContext.restoreGraphicsState()
        let text = NSAttributedString(string: action, attributes: [.font: Self.actionFont(metrics), .foregroundColor: ink])
        Self.draw(text, in: end.insetBy(dx: Self.actionPadding, dy: 0), cut: .byClipping)
    }

    private func drawIcon(_ item: Item, in row: NSRect) {
        guard let name = item.icon else { return }
        let tint = IconStore.color(hex: item.tint)
        guard let image = IconStore.inked(name, dark: IconStore.luminance(tint) > 0.72) else { return }
        let tile = NSRect(x: row.minX + metrics.tileX, y: row.midY - metrics.tile / 2, width: metrics.tile, height: metrics.tile)
        let path = NSBezierPath(roundedRect: tile, xRadius: metrics.tileRadius, yRadius: metrics.tileRadius)
        tint.setFill()
        path.fill()
        NSColor.white.withAlphaComponent(0.18).setStroke()
        path.lineWidth = 0.5
        path.stroke()
        let scale = min(1, metrics.tile / ListMetrics.regular.tile)
        let glyph = NSSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
        let target = backingAlignedRect(NSRect(
            x: tile.midX - glyph.width / 2,
            y: tile.midY - glyph.height / 2,
            width: glyph.width,
            height: glyph.height
        ), options: .alignAllEdgesNearest)
        image.draw(in: target, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }

    func rowRect(_ index: Int) -> NSRect {
        NSRect(x: metrics.inset, y: top(index), width: bounds.width - 2 * metrics.inset, height: metrics.rowHeight)
    }

    func select(_ index: Int) {
        guard index != selected else { return }
        for row in [selected, index] where row >= 0 && row < items.count { setNeedsDisplay(rowRect(row)) }
        selected = index
        if total > items.count { setNeedsDisplay(footerRect) }
    }

    override func draw(_ dirtyRect: NSRect) {
        if let background = background {
            background.setFill()
            bounds.fill()
        }
        let headed = Self.headed(items)
        for (index, item) in items.enumerated() {
            let row = rowRect(index)
            if headed[index], let group = item.group { drawHeader(group, above: row) }
            guard row.intersects(dirtyRect) else { continue }
            let active = index == selected
            if active {
                NSColor.controlAccentColor.setFill()
                NSBezierPath(roundedRect: row, xRadius: metrics.rowRadius, yRadius: metrics.rowRadius).fill()
            }
            drawIcon(item, in: row)
            let onAccent: NSColor = Self.needsDarkInk(.controlAccentColor) ? .black : .white
            let ink: NSColor = active ? onAccent : .labelColor
            let x = row.minX + metrics.labelOffset
            let taken = active ? Self.ending(item, room: row.maxX - 10 - x, metrics: metrics) : 0
            if taken > 0 { drawAction(item, in: row, ink: ink) }
            let right = row.maxX - 10 - taken
            let said = taken > 0 && item.detail == "Run"
            let span = said ? nil : Self.detailSpan(item, column: column, whole: active, room: right - x, metrics: metrics)
            Self.draw(name(item, ink: ink, active: active), in: NSRect(x: x, y: row.minY, width: span.map { $0.start - metrics.detailGap } ?? right - x, height: row.height), cut: .byTruncatingMiddle)
            guard let span, let text = item.detail else { continue }
            let start = x + span.start
            let pushed = span.start > column + metrics.detailGap
            let detail = NSAttributedString(string: text, attributes: [.font: metrics.detailFont, .foregroundColor: active ? onAccent.withAlphaComponent(pushed ? 0.5 : 0.8) : Self.detailColor])
            Self.draw(detail, in: NSRect(x: start, y: row.minY, width: right - start, height: row.height), cut: .byTruncatingTail)
        }
        if Self.hasFooter(items: items, note: note, total: total) { drawFooter() }
    }
}

final class PopupController {
    private let panel: PopupPanel
    private let list = ListView()
    private var glass: NSView?
    private var fallback: NSVisualEffectView?
    private var width: CGFloat = 0
    static let widthStep: CGFloat = 20
    static let fade: TimeInterval = 0.08

    init() {
        panel = PopupPanel(
            contentRect: NSRect(x: 0, y: 0, width: 240, height: 100),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isFloatingPanel = true
        panel.level = .popUpMenu
        panel.hasShadow = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hidesOnDeactivate = false
        panel.ignoresMouseEvents = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.animationBehavior = .none

        list.autoresizingMask = [.width, .height]
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            glass.cornerRadius = 12
            glass.contentView = list
            panel.contentView = glass
            self.glass = glass
        } else {
            let background = NSVisualEffectView()
            background.material = .menu
            background.state = .active
            background.blendingMode = .behindWindow
            background.wantsLayer = true
            background.layer?.cornerRadius = 9
            background.layer?.masksToBounds = true
            background.layer?.borderWidth = 0.5
            background.layer?.borderColor = NSColor.separatorColor.cgColor
            background.addSubview(list)
            panel.contentView = background
            fallback = background
        }
    }

    static let fewest = 8
    static let gap: CGFloat = 6

    private(set) var lastFrame: CGRect?

    func show(_ rows: Rows, placement: Placement) {
        lastFrame = nil
        let items = rows.items
        guard !items.isEmpty else { return hide() }
        let opening = !panel.isVisible
        if opening {
            applyMetrics(.current)
            applyTheme(.current)
        }
        let column = ListView.column(for: items, longest: rows.longest, metrics: list.metrics)
        let needed = ListView.size(for: items, note: rows.note, total: rows.total, column: column, metrics: list.metrics)
        width = min(max(opening ? 0 : width, (needed.width / Self.widthStep).rounded(.up) * Self.widthStep), ListView.maxWidth)
        let size = NSSize(width: width, height: needed.height)
        let primary = Geometry.primaryHeight()
        let visible = Self.bounds(placement, primary: primary)
        guard let frame = Self.frame(size: size, placement: placement, primary: primary, visible: visible) else { return hide() }

        lastFrame = CGRect(x: frame.minX, y: primary - frame.maxY, width: frame.width, height: frame.height)
        list.fill(rows, column: column)
        if panel.frame != frame { panel.setFrame(frame, display: false) }
        if list.superview === panel.contentView { list.frame = panel.contentView?.bounds ?? .zero }
        list.needsDisplay = true
        guard opening else { return }
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = Self.fade
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            panel.animator().alphaValue = 1
        }
    }

    func fitting(_ rows: Rows, placement: Placement, lines: Int) -> Rows {
        let primary = Geometry.primaryHeight()
        return Self.fit(rows, placement: placement, lines: lines, primary: primary, visible: Self.bounds(placement, primary: primary),
                        metrics: panel.isVisible ? list.metrics : .current)
    }

    private static func bounds(_ placement: Placement, primary: CGFloat) -> NSRect {
        let anchor = CGRect(x: placement.x, y: placement.yTop, width: 1, height: placement.yBelow - placement.yTop)
        let screen = Geometry.screen(containing: anchor) ?? NSScreen.main
        let surface = placement.surface
        return Geometry.popupBounds(
            visible: screen?.visibleFrame ?? .zero,
            screen: screen?.frame ?? .zero,
            surface: CGRect(x: surface.x, y: Double(primary) - surface.y - surface.h, width: surface.w, height: surface.h)
        )
    }

    static func fit(_ rows: Rows, placement: Placement, lines: Int, primary: CGFloat, visible: NSRect, metrics: ListMetrics) -> Rows {
        func height(_ items: [Item]) -> CGFloat { ListView.height(for: items, note: rows.note, total: rows.total, metrics: metrics) }
        let below = primary - CGFloat(placement.yBelow) - gap - visible.minY
        let above = visible.maxY - primary + CGFloat(placement.yTop) - gap
        let side = height(Array(rows.items.prefix(fewest))) <= below ? below : max(below, above)
        let limit = rows.fixed ? side : min(side, CGFloat(placement.cellH) * CGFloat(lines) / 2)
        var fitted = rows
        while fitted.items.count > fewest, height(fitted.items) > limit {
            if fitted.selected < fitted.items.count - 1 {
                fitted.items.removeLast()
            } else {
                fitted.items.removeFirst()
                fitted.first += 1
                fitted.selected -= 1
            }
        }
        return fitted
    }

    static func frame(size: NSSize, placement: Placement, primary: CGFloat, visible: NSRect) -> NSRect? {
        guard placement.x.isFinite, placement.yTop.isFinite, placement.yBelow.isFinite else { return nil }
        var top = primary - CGFloat(placement.yBelow) - gap
        if top - size.height < visible.minY {
            top = primary - CGFloat(placement.yTop) + size.height + gap
        }
        top = min(max(top, visible.minY + size.height), visible.maxY)
        var x = CGFloat(placement.x)
        if x + size.width > visible.maxX { x = visible.maxX - size.width }
        if x < visible.minX { x = visible.minX }
        return NSRect(x: x, y: top - size.height, width: size.width, height: size.height)
    }

    private func applyMetrics(_ metrics: ListMetrics) {
        list.metrics = metrics
        if #available(macOS 26.0, *), let glass = glass as? NSGlassEffectView {
            glass.cornerRadius = metrics.corner
        }
        fallback?.layer?.cornerRadius = metrics.corner - 3
    }

    private func applyTheme(_ theme: PopupTheme) {
        panel.appearance = theme.appearance
        guard let fallback = fallback else { return }
        fallback.effectiveAppearance.performAsCurrentDrawingAppearance {
            fallback.layer?.borderColor = NSColor.separatorColor.cgColor
        }
    }

    func select(_ index: Int) {
        list.select(index)
    }

    func hide() {
        panel.orderOut(nil)
        panel.alphaValue = 1
    }
}
