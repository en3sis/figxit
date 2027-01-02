import AppKit
import ApplicationServices

struct Terminal {
    let pid: pid_t
    let name: String?
    let bundleId: String?
}

enum Follow {
    case kept, hidden, caret
    case placed(Placement)
}

struct Target {
    let terminal: Terminal
    let floating: Bool
    let window: (id: Int, frame: CGRect)?
}

struct SideTabs: Equatable {
    let width: CGFloat
    let left: Bool
    let margin: CGFloat
}

enum Refusal: String, Error {
    case behind = "terminal not in front"
    case floatingWithoutAccess = "terminal window floats, and Accessibility is off"
    case moved = "terminal window changed"
    case unplaced = "no terminal window"
}

enum Offer {
    case pane, floating, tree
}

enum Shown {
    case refused(Refusal)
    case caret(Target)
    case placed(Target, Placement)
}

enum Geometry {
    static let assumedTitlebar: CGFloat = 28
    static let physicalPixels: Set<String> = [Ghostty.bundleID, "net.kovidgoyal.kitty", "com.github.wez.wezterm"]
    static let cellPadding: [String: CGSize] = ["com.github.wez.wezterm": CGSize(width: 1, height: 0.5)]
    static let iTerm = "com.googlecode.iterm2"
    static let spareColumns: CGFloat = 100
    static let scrollBar: CGFloat = 17
    static let axTimeout: Float = 0.05
    static let surfaceDepth = 3
    private static var treeRequested: Set<pid_t> = []

    static var editorTree: Bool {
        Config.on("editor-terminals")
    }

    static func frontTerminal() -> Terminal? {
        guard let app = NSWorkspace.shared.frontmostApplication,
              app.processIdentifier != ProcessInfo.processInfo.processIdentifier
        else { return nil }
        return Terminal(pid: app.processIdentifier, name: app.localizedName, bundleId: app.bundleIdentifier)
    }

    static func focusedApp() -> pid_t? {
        guard AXIsProcessTrusted(), let app = axElement(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute) else { return nil }
        var pid: pid_t = 0
        return AXUIElementGetPid(app, &pid) == .success ? pid : nil
    }

    static func parentPid(_ pid: pid_t) -> pid_t? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
        return info.kp_eproc.e_ppid
    }

    static func runningApp(_ pid: pid_t) -> (terminal: Terminal, policy: NSApplication.ActivationPolicy)? {
        guard let app = NSRunningApplication(processIdentifier: pid) else { return nil }
        return (Terminal(pid: pid, name: app.localizedName, bundleId: app.bundleIdentifier), app.activationPolicy)
    }

    static func host(of pid: pid_t, parent: (pid_t) -> pid_t? = parentPid,
                     app: (pid_t) -> (terminal: Terminal, policy: NSApplication.ActivationPolicy)? = runningApp) -> Terminal? {
        var next: pid_t? = pid
        var accessory: Terminal?
        for _ in 0..<64 {
            guard let current = next, current > 1 else { break }
            if let found = app(current) {
                if found.policy == .regular { return found.terminal }
                if found.policy == .accessory { accessory = accessory ?? found.terminal }
            }
            next = parent(current)
        }
        return accessory
    }

    static func target(pid: Int?, client: Int?, seen: [Int: (window: Int?, floating: Bool)], host: (pid_t) -> Terminal?,
                       trusted: Bool = AXIsProcessTrusted(), frontmost: () -> Terminal? = frontTerminal, focused: () -> pid_t? = focusedApp,
                       windows: () -> [[String: Any]] = windowList, focusedWindow: (pid_t) -> CGRect? = axWindowFrame) -> Result<Target, Refusal> {
        let front = frontmost()
        let terminal: Terminal
        var floating = false
        if let found = (client ?? pid).flatMap({ pid_t(exactly: $0) }).flatMap(host) {
            terminal = found
            if front?.pid != found.pid {
                guard focused() == found.pid else {
                    let floats = !trusted && window(in: windows(), pid: found.pid, layers: 1...Int.max) != nil
                    return .failure(floats ? .floatingWithoutAccess : .behind)
                }
                floating = true
            }
        } else if let front = front {
            terminal = front
        } else {
            return .failure(.behind)
        }
        let window = window(in: windows(), pid: terminal.pid, layers: floating ? 0...Int.max : 0...0, focused: trusted ? focusedWindow(terminal.pid) : nil)
        if let last = pid.flatMap({ seen[$0] }), last.floating == floating, last.window != window?.id {
            return .failure(.moved)
        }
        return .success(Target(terminal: terminal, floating: floating, window: window))
    }

    static func isRunning(_ pid: Int) -> Bool {
        guard let pid = pid_t(exactly: pid), pid > 0 else { return false }
        return kill(pid, 0) == 0 || errno == EPERM
    }

    static func remember(_ shell: Int, window: Int?, floating: Bool, in seen: [Int: (window: Int?, floating: Bool)], cap: Int = 32,
                         running: (Int) -> Bool = isRunning) -> [Int: (window: Int?, floating: Bool)] {
        var kept = seen.filter { $0.key != shell && running($0.key) }
        while kept.count >= cap, let key = kept.keys.first { kept[key] = nil }
        kept[shell] = (window, floating)
        return kept
    }

    static func remember(_ shown: Shown, pid: Int?, seen: [Int: (window: Int?, floating: Bool)], hosts: [pid_t: Terminal?],
                         running: (Int) -> Bool = isRunning) -> (seen: [Int: (window: Int?, floating: Bool)], hosts: [pid_t: Terminal?]) {
        switch shown {
        case .refused(.behind):
            return (seen, [:])
        case .refused(.moved):
            return (seen.filter { $0.key != pid }, hosts)
        case .refused:
            return (seen, hosts)
        case .caret(let target), .placed(let target, _):
            guard let pid = pid else { return (seen, hosts) }
            return (remember(pid, window: target.window?.id, floating: target.floating, in: seen, running: running), hosts)
        }
    }

    static func show(_ decided: Result<Target, Refusal>, grid: Grid, trusted: Bool = AXIsProcessTrusted(), caret: (Terminal) -> Bool = Caret.handles,
                     locate: (Grid, Terminal, CGRect?) -> (placement: Placement?, split: Bool) = Geometry.locate(grid:terminal:window:),
                     electron: (Terminal) -> Bool = { Geometry.electron($0) }, offer: (Offer) -> Void) -> Shown {
        let target: Target
        switch decided {
        case .failure(let refusal):
            if refusal == .floatingWithoutAccess { offer(.floating) }
            return .refused(refusal)
        case .success(let found):
            target = found
        }
        if caret(target.terminal) { return .caret(target) }
        let located = locate(grid, target.terminal, target.window?.frame)
        guard let placement = located.placement else {
            if located.split, !trusted { offer(.pane) }
            if located.split, trusted, !editorTree, electron(target.terminal) { offer(.tree) }
            return .refused(.unplaced)
        }
        return .placed(target, placement)
    }

    static func windowList() -> [[String: Any]] {
        let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
        return CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
    }

    static func cgWindow(pid: pid_t, floating: Bool = false) -> (id: Int, frame: CGRect)? {
        window(in: windowList(), pid: pid, layers: floating ? 0...Int.max : 0...0, focused: axWindowFrame(pid: pid))
    }

    static func window(in list: [[String: Any]], pid: pid_t, layers: ClosedRange<Int>, focused: CGRect? = nil) -> (id: Int, frame: CGRect)? {
        var first: (id: Int, frame: CGRect)?
        for info in list {
            guard let owner = info[kCGWindowOwnerPID as String] as? pid_t, owner == pid,
                  let layer = info[kCGWindowLayer as String] as? Int, layers.contains(layer),
                  let id = info[kCGWindowNumber as String] as? Int,
                  let bounds = info[kCGWindowBounds as String] as? [String: Any],
                  let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary),
                  rect.width > 100, rect.height > 100
            else { continue }
            guard let focused = focused else { return (id, rect) }
            if sameFrame(rect, focused) { return (id, rect) }
            first = first ?? (id, rect)
        }
        return first
    }

    private static func sameFrame(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minX - b.minX) <= 1 && abs(a.minY - b.minY) <= 1 && abs(a.width - b.width) <= 1 && abs(a.height - b.height) <= 1
    }

    static func follow(_ current: (id: Int, frame: CGRect)?, window: Int?, frame: CGRect?, grid: Grid, terminal: Terminal,
                       caret: (Terminal) -> Bool = Caret.handles,
                       locate: (Grid, Terminal, CGRect?) -> (placement: Placement?, split: Bool) = Geometry.locate(grid:terminal:window:)) -> Follow {
        if current?.id != window { return .hidden }
        guard current?.frame != frame else { return .kept }
        if caret(terminal) { return .caret }
        if current?.frame.size != frame?.size { return .hidden }
        guard let placement = locate(grid, terminal, current?.frame).placement else { return .hidden }
        return .placed(placement)
    }

    static func cgWindowFrame(pid: pid_t) -> CGRect? {
        cgWindow(pid: pid)?.frame
    }

    static func axAttribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }

    static func axElement(_ element: AXUIElement, _ name: String) -> AXUIElement? {
        guard let value = axAttribute(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    static func axFrame(_ element: AXUIElement) -> CGRect? {
        guard let posValue = axAttribute(element, kAXPositionAttribute),
              let sizeValue = axAttribute(element, kAXSizeAttribute),
              CFGetTypeID(posValue) == AXValueGetTypeID(),
              CFGetTypeID(sizeValue) == AXValueGetTypeID()
        else { return nil }
        var point = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetValue(posValue as! AXValue, .cgPoint, &point),
              AXValueGetValue(sizeValue as! AXValue, .cgSize, &size)
        else { return nil }
        return CGRect(origin: point, size: size)
    }

    static func axRole(_ element: AXUIElement) -> String {
        (axAttribute(element, kAXRoleAttribute) as? String) ?? "?"
    }

    static func axFocused(pid: pid_t) -> (element: AXUIElement, node: AXNode)? {
        let app = AXUIElementCreateApplication(pid)
        guard let element = axElement(app, kAXFocusedUIElementAttribute) else { return nil }
        return (element, AXNode(depth: 0, role: axRole(element), frame: axFrame(element).map(Rect.init)))
    }

    static func manualAccessibility(_ pid: pid_t) {
        AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), "AXManualAccessibility" as CFString, kCFBooleanTrue)
    }

    static func bundleURL(_ pid: pid_t) -> URL? {
        NSRunningApplication(processIdentifier: pid)?.bundleURL
    }

    static func electron(_ terminal: Terminal, bundle: (pid_t) -> URL? = bundleURL) -> Bool {
        guard let app = bundle(terminal.pid) else { return false }
        return FileManager.default.fileExists(atPath: app.appendingPathComponent("Contents/Frameworks/Electron Framework.framework").path)
    }

    static func requestTree(_ terminal: Terminal, wanted: Bool = editorTree, bundle: (pid_t) -> URL? = bundleURL,
                            write: (pid_t) -> Void = manualAccessibility) -> Bool {
        guard wanted, !treeRequested.contains(terminal.pid), electron(terminal, bundle: bundle) else { return false }
        treeRequested.insert(terminal.pid)
        write(terminal.pid)
        return true
    }

    static func axSurface(_ terminal: Terminal) -> CGRect? {
        let app = AXUIElementCreateApplication(terminal.pid)
        var element = axElement(app, kAXFocusedUIElementAttribute)
        if element == nil, requestTree(terminal) {
            element = axElement(app, kAXFocusedUIElementAttribute)
        }
        for _ in 0...surfaceDepth {
            guard let current = element, axRole(current) != kAXWindowRole as String else { return nil }
            element = axElement(current, kAXParentAttribute)
            if let frame = axFrame(current),
               let surface = visibleSurface(frame, parentRole: element.map(axRole), parentFrame: element.flatMap(axFrame)) {
                return surface
            }
        }
        return nil
    }

    static func visibleSurface(_ frame: CGRect, parentRole: String?, parentFrame: @autoclosure () -> CGRect?) -> CGRect? {
        var visible = frame
        if parentRole == kAXScrollAreaRole as String, let parent = parentFrame() { visible = frame.intersection(parent) }
        return visible.width > 100 && visible.height > 100 ? visible : nil
    }

    static func axWindow(pid: pid_t) -> AXUIElement? {
        axElement(AXUIElementCreateApplication(pid), kAXFocusedWindowAttribute)
    }

    static func axWindowFrame(pid: pid_t) -> CGRect? {
        guard AXIsProcessTrusted(), let window = axWindow(pid: pid) else { return nil }
        return axFrame(window)
    }

    static func axTree(_ root: AXUIElement, maxDepth: Int = 5, limit: Int = 60) -> [AXNode] {
        var nodes: [AXNode] = []
        func walk(_ element: AXUIElement, _ depth: Int) {
            guard nodes.count < limit else { return }
            nodes.append(AXNode(depth: depth, role: axRole(element), frame: axFrame(element).map(Rect.init)))
            guard depth < maxDepth,
                  let children = axAttribute(element, kAXChildrenAttribute) as? [AXUIElement]
            else { return }
            for child in children { walk(child, depth + 1) }
        }
        walk(root, 0)
        return nodes
    }

    static func primaryHeight() -> CGFloat {
        NSScreen.screens.first?.frame.height ?? 0
    }

    static func screen(containing rect: CGRect) -> NSScreen? {
        let height = primaryHeight()
        let flipped = CGRect(x: rect.minX, y: height - rect.maxY, width: rect.width, height: rect.height)
        return NSScreen.screens.max { a, b in
            a.frame.intersection(flipped).width * a.frame.intersection(flipped).height
                < b.frame.intersection(flipped).width * b.frame.intersection(flipped).height
        }
    }

    static func popupBounds(visible: CGRect, screen: CGRect, surface: CGRect) -> CGRect {
        let covered = surface.intersection(screen)
        return covered.isNull || covered.isEmpty ? visible : visible.union(covered)
    }

    static func cellPoints(px: Double?, scale: CGFloat, estimate: CGFloat) -> CGFloat {
        guard let px = px, px > 0 else { return estimate }
        let scaled = CGFloat(px) / scale
        let raw = CGFloat(px)
        return abs(scaled - estimate) <= abs(raw - estimate) ? scaled : raw
    }

    static func iTermSetting(_ key: String) -> Double? {
        (CFPreferencesCopyAppValue(key as CFString, iTerm as CFString) as? NSNumber)?.doubleValue
    }

    static func sideTabs(_ bundleId: String, setting: (String) -> Double? = iTermSetting) -> SideTabs? {
        guard bundleId == iTerm, let position = setting("TabViewType"), position == 2 || position == 3 else { return nil }
        return SideTabs(width: CGFloat(setting("LeftTabBarWidth") ?? 150).rounded(), left: position == 2, margin: CGFloat(setting("TerminalMargin") ?? 5))
    }

    static func locate(grid: Grid, terminal: Terminal, window: CGRect?) -> (placement: Placement?, split: Bool) {
        if grid.right == true, grid.cellPxW == nil || grid.cellPxH == nil { return (nil, false) }
        let surface = AXIsProcessTrusted() ? axSurface(terminal) : nil
        let scale = (surface ?? window).flatMap { screen(containing: $0)?.backingScaleFactor } ?? 2
        return place(grid: grid, terminal: terminal, surface: surface, window: window, scale: scale)
    }

    static func place(grid: Grid, terminal: Terminal, surface: CGRect?, window: CGRect?, scale: CGFloat,
                      bundle: (pid_t) -> URL? = bundleURL, ghostty: Ghostty = .shared, tabs: (String) -> SideTabs? = { sideTabs($0) }) -> (placement: Placement?, split: Bool) {
        let bundleId = terminal.bundleId ?? ""
        if surface == nil, electron(terminal, bundle: bundle) { return (nil, true) }
        guard let base = surface ?? window else { return (nil, false) }
        let grid = bundleId == Ghostty.bundleID ? ghostty.padded(grid) : grid
        let physical = physicalPixels.contains(bundleId)
        let padCells = cellPadding[bundleId] ?? .zero
        if let surface = surface, let window = window, windowWide(surface, in: window) {
            let check = fit(grid: grid, base: window, focused: false, scale: scale, physical: physical, padCells: padCells)
            if check.placement == nil { return check }
        }
        return fit(grid: grid, base: base, focused: surface != nil, scale: scale, physical: physical, padCells: padCells,
                   tabs: surface == nil ? tabs(bundleId) : nil)
    }

    static func windowWide(_ surface: CGRect, in window: CGRect) -> Bool {
        abs(surface.minX - window.minX) <= 1 && abs(surface.maxX - window.maxX) <= 1 && abs(surface.maxY - window.maxY) <= 1
            && surface.minY - window.minY <= 2 * assumedTitlebar
    }

    static func fit(grid: Grid, base: CGRect, focused: Bool, scale: CGFloat, physical: Bool, padCells: CGSize = .zero,
                    tabs: SideTabs? = nil) -> (placement: Placement?, split: Bool) {
        if grid.right == true, grid.cellPxW == nil || grid.cellPxH == nil { return (nil, false) }
        let fixedX = CGFloat(grid.padX ?? 0)
        let fixedY = CGFloat(grid.padY ?? 0)
        let cols = CGFloat(max(grid.cols, 1))
        let rows = CGFloat(max(grid.rows, 1))
        let source = focused ? "ax" : "cg"
        var cellW = cellPoints(px: grid.cellPxW, scale: scale, estimate: (base.width - 2 * fixedX) / cols)
        var cellH: CGFloat = 0
        var padX: CGFloat { fixedX + padCells.width * cellW }
        var padY: CGFloat { fixedY + padCells.height * cellH }

        var top: CGFloat
        if source == "ax" {
            cellH = cellPoints(px: grid.cellPxH, scale: scale, estimate: (base.height - 2 * fixedY) / rows)
            top = base.minY
        } else if grid.cellPxH != nil {
            cellH = cellPoints(px: grid.cellPxH, scale: scale, estimate: (base.height - assumedTitlebar - 2 * fixedY) / rows)
            top = base.minY + max(0, base.height - rows * cellH - 2 * padY)
        } else {
            cellH = (base.height - assumedTitlebar - 2 * fixedY) / rows
            top = base.minY + assumedTitlebar
        }

        func span(_ cellW: CGFloat) -> CGFloat {
            grid.right == true ? max(cols, ((base.width - 2 * padX) / cellW + 0.01).rounded(.down)) : cols
        }

        func spare(_ cellW: CGFloat, _ cellH: CGFloat) -> (w: CGFloat, h: CGFloat) {
            (base.width - span(cellW) * cellW - 2 * padX, base.height - rows * cellH - 2 * padY)
        }

        func besideTabs(_ cellW: CGFloat, _ cellH: CGFloat) -> Bool {
            guard let tabs = tabs else { return false }
            let rest = spare(cellW, cellH).w - tabs.width - 2 * tabs.margin
            return rest >= -1 && rest <= cellW + scrollBar
        }

        func spareLimit(_ cellW: CGFloat) -> CGFloat {
            tabs.map { 2 * $0.margin + cellW + scrollBar } ?? min(spareColumns, 0.12 * base.width)
        }

        func fills(_ cellW: CGFloat, _ cellH: CGFloat) -> Bool {
            let (spareW, spareH) = spare(cellW, cellH)
            return spareW >= -0.02 * base.width && (spareW <= spareLimit(cellW) || besideTabs(cellW, cellH))
                && spareH >= -0.02 * base.height && spareH <= max(100, 0.2 * base.height)
        }

        func split(_ cellW: CGFloat, _ cellH: CGFloat) -> Bool {
            let (spareW, spareH) = spare(cellW, cellH)
            return spareW >= -0.02 * base.width && spareH >= -0.02 * base.height && !fills(cellW, cellH)
        }

        if grid.pane == true, source == "cg", let pxW = grid.cellPxW, let pxH = grid.cellPxH {
            let fits = cols * CGFloat(pxW) <= base.width * 1.02 && rows * CGFloat(pxH) <= base.height * 1.02
            let unit = physical || !fits ? scale : 1
            cellW = CGFloat(pxW) / unit
            cellH = CGFloat(pxH) / unit
            guard fills(cellW, cellH) else { return (nil, split(cellW, cellH)) }
            top = base.minY + max(0, base.height - rows * cellH - 2 * padY)
        } else if grid.pane == true, source == "cg" {
            return (nil, false)
        } else if grid.pane != true, source == "cg", grid.cellPxW != nil, grid.cellPxH != nil, !fills(cellW, cellH) {
            return (nil, split(cellW, cellH))
        }

        if grid.right == true {
            top = base.minY + max(0, base.height - rows * cellH - 2 * padY)
        }

        var left = base.minX + padX
        if let tabs = tabs, tabs.left, besideTabs(cellW, cellH) { left += tabs.width + tabs.margin }
        top += padY
        if let balance = grid.balance {
            func half(_ length: CGFloat) -> CGFloat { max(0, (length * scale / 2).rounded(.down) / scale) }
            let titlebar = focused ? 0 : min(assumedTitlebar, max(0, base.height - rows * cellH - 2 * padY))
            let height = base.height - titlebar
            let lines = grid.right == true ? max(rows, ((height - 2 * padY) / cellH + 0.01).rounded(.down)) : rows
            let above = half(height - lines * cellH)
            left = base.minX + half(base.width - span(cellW) * cellW)
            top = base.minY + titlebar + (balance == "equal" ? above : min(above, half(2 * padX + cellW))) + (lines - rows) * cellH
        }

        let x = left + (span(cellW) - cols + CGFloat(grid.col)) * cellW
        let yTop = top + CGFloat(grid.row) * cellH
        return (Placement(
            source: source,
            surface: Rect(base),
            cellW: Double(cellW),
            cellH: Double(cellH),
            x: Double(x),
            yTop: Double(yTop),
            yBelow: Double(yTop + cellH)
        ), false)
    }

    static func probe(grid: Grid?) -> ProbeReply {
        let trusted = AXIsProcessTrusted()
        guard let terminal = frontTerminal() else {
            return ProbeReply(app: nil, bundleId: nil, axTrusted: trusted, scale: 0, cgWindow: nil,
                              axWindow: nil, axFocused: nil, axTree: [], placement: nil, split: nil)
        }
        let cg = cgWindowFrame(pid: terminal.pid)
        let window = trusted ? axWindow(pid: terminal.pid) : nil
        let scale = cg.flatMap { screen(containing: $0)?.backingScaleFactor } ?? 0
        let located = grid.map { locate(grid: $0, terminal: terminal, window: cg) }
        return ProbeReply(
            app: terminal.name,
            bundleId: terminal.bundleId,
            axTrusted: trusted,
            scale: Double(scale),
            cgWindow: cg.map(Rect.init),
            axWindow: window.flatMap(axFrame).map(Rect.init),
            axFocused: trusted ? axFocused(pid: terminal.pid)?.node : nil,
            axTree: window.map { axTree($0) } ?? [],
            placement: located?.placement,
            split: located?.split
        )
    }
}
