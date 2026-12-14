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

    var tint: NSColor? {
        switch self {
        case .system: return nil
        case .light: return NSColor(white: 1, alpha: 0.6)
        case .dark: return NSColor(white: 0.08, alpha: 0.6)
        }
    }

    var appearance: NSAppearance? {
        switch self {
        case .system: return nil
        case .light: return NSAppearance(named: .aqua)
        case .dark: return NSAppearance(named: .darkAqua)
        }
    }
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

    override var isFlipped: Bool { true }

    static func size(for items: [Item], note: String? = nil, metrics m: ListMetrics = .current) -> NSSize {
        let rows = items.map { item -> CGFloat in
            let label = (item.label as NSString).size(withAttributes: [.font: m.labelFont]).width
            let detail = item.detail.map { ($0 as NSString).size(withAttributes: [.font: m.detailFont]).width + m.detailGap + 8 } ?? 0
            return label + detail
        }
        let footer = note.map { ($0 as NSString).size(withAttributes: [.font: m.detailFont]).width } ?? 0
        let widest = (rows + [footer]).max() ?? 0
        let width = min(max(widest + 2 * m.inset + m.labelOffset + 14, m.minWidth), maxWidth)
        let headers = CGFloat(headed(items).filter { $0 }.count) * headerHeight(m)
        return NSSize(width: width, height: CGFloat(items.count) * m.rowHeight + headers + 2 * m.inset + (note == nil ? 0 : footerHeight(m)))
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

    private func drawNote(_ text: String) {
        let top = (items.isEmpty ? metrics.inset : rowRect(items.count - 1).maxY) + metrics.inset / 2
        let height = Self.footerHeight(metrics)
        NSColor.separatorColor.setFill()
        NSRect(x: metrics.inset + 6, y: top, width: bounds.width - 2 * metrics.inset - 12, height: 0.5).fill()
        let mid = top + metrics.inset / 2 + height / 2
        let config = NSImage.SymbolConfiguration(pointSize: metrics.detailFont.pointSize, weight: .medium)
            .applying(NSImage.SymbolConfiguration(paletteColors: [Self.detailColor]))
        if let symbol = NSImage(systemSymbolName: "exclamationmark.circle", accessibilityDescription: nil)?.withSymbolConfiguration(config) {
            let x = metrics.inset + metrics.tileX + (metrics.tile - symbol.size.width) / 2
            symbol.draw(in: NSRect(x: x, y: mid - symbol.size.height / 2, width: symbol.size.width, height: symbol.size.height),
                        from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
        let label = NSAttributedString(string: text, attributes: [.font: metrics.detailFont, .foregroundColor: Self.detailColor])
        let size = label.size()
        label.draw(at: NSPoint(x: metrics.inset + metrics.labelOffset, y: mid - size.height / 2))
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
            let labelColor: NSColor = active ? .white : .labelColor
            let detailColor: NSColor = active ? NSColor.white.withAlphaComponent(0.8) : Self.detailColor
            let label = NSAttributedString(string: item.label, attributes: [.font: metrics.labelFont, .foregroundColor: labelColor])
            let labelSize = label.size()
            label.draw(at: NSPoint(x: row.minX + metrics.labelOffset, y: row.midY - labelSize.height / 2))
            if let text = item.detail {
                let detail = NSAttributedString(string: text, attributes: [.font: metrics.detailFont, .foregroundColor: detailColor])
                let size = detail.size()
                let x = max(row.minX + metrics.labelOffset + labelSize.width + metrics.detailGap, row.maxX - 10 - size.width)
                detail.draw(at: NSPoint(x: x, y: row.midY - size.height / 2))
            }
        }
        if let note = note { drawNote(note) }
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

    func show(items: [Item], note: String?, selected: Int, placement: Placement) {
        guard !items.isEmpty else { return hide() }
        let opening = !panel.isVisible
        if opening {
            applyMetrics(.current)
            applyTheme(.current)
        }
        let needed = ListView.size(for: items, note: note, metrics: list.metrics)
        width = min(max(opening ? 0 : width, (needed.width / Self.widthStep).rounded(.up) * Self.widthStep), ListView.maxWidth)
        let size = NSSize(width: width, height: needed.height)
        let primary = Geometry.primaryHeight()
        let anchor = CGRect(x: placement.x, y: placement.yTop, width: 1, height: placement.yBelow - placement.yTop)
        let screen = Geometry.screen(containing: anchor) ?? NSScreen.main
        let surface = placement.surface
        let visible = Geometry.popupBounds(
            visible: screen?.visibleFrame ?? .zero,
            screen: screen?.frame ?? .zero,
            surface: CGRect(x: surface.x, y: Double(primary) - surface.y - surface.h, width: surface.w, height: surface.h)
        )
        guard let frame = Self.frame(size: size, placement: placement, primary: primary, visible: visible) else { return hide() }

        list.items = items
        list.note = note
        list.selected = selected < 0 ? -1 : min(selected, items.count - 1)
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

    static func frame(size: NSSize, placement: Placement, primary: CGFloat, visible: NSRect) -> NSRect? {
        guard placement.x.isFinite, placement.yTop.isFinite, placement.yBelow.isFinite else { return nil }
        var top = primary - CGFloat(placement.yBelow) - 2
        if top - size.height < visible.minY {
            top = primary - CGFloat(placement.yTop) + size.height + 2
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
        if #available(macOS 26.0, *), let glass = glass as? NSGlassEffectView {
            glass.tintColor = theme.tint
        }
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
