import AppKit
import ServiceManagement
import ApplicationServices

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var signals: [DispatchSourceSignal] = []
    private let popup = PopupController()
    private var shown: (terminal: Terminal, floating: Bool, window: Int?, frame: CGRect?, grid: Grid, rows: Rows, caret: Int, id: Int)?
    private var geometry: PopupGeometry?
    private var shownBy: Int32?
    private var seen: [Int: (window: Int?, floating: Bool)] = [:]
    private var hosts: [pid_t: Terminal?] = [:]
    private let caret: CaretClient
    private var watcher: Timer?
    private var observer: AXObserver?
    private var focused: AXUIElement?
    private var server: SocketServer?
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    init(caret: CaretClient = CaretClient()) {
        self.caret = caret
    }

    static func moveToInstall() -> Bool {
        guard let payload = Bundle.main.resourceURL?.appendingPathComponent("figxit/bin/figxit-engine"),
              FileManager.default.isExecutableFile(atPath: payload.path),
              let engine = Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("figxit-engine")
        else { return false }
        let start = Process()
        start.executableURL = engine
        start.arguments = ["start"]
        start.standardInput = FileHandle.nullDevice
        start.standardOutput = FileHandle.nullDevice
        start.standardError = FileHandle.nullDevice
        try? start.run()
        start.waitUntilExit()
        return true
    }

    static var socketPath: String {
        if let override = ProcessInfo.processInfo.environment["FIGXIT_HELPER_SOCK"] { return override }
        return NSHomeDirectory() + "/.local/state/figxit/helper.sock"
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if [.enabled, .requiresApproval].contains(SMAppService.mainApp.status) { try? SMAppService.mainApp.unregister() }
        if Self.moveToInstall() { exit(0) }
        let server = SocketServer(path: Self.socketPath, handler: { [weak self] in self?.handle($0, from: $1) }, closed: { [weak self] in self?.closed($0) })
        switch server.start() {
        case .listening:
            break
        case .running:
            exit(0)
        case .tooLong(let length):
            fail("Its socket path, \(Self.socketPath), is \(length) bytes long, and macOS allows at most 103. Figxit does not work with a home folder path this long.")
        case .failed(let reason):
            fail("\(reason)\n\nMake sure your user owns that folder and can write to it, then open Figxit again.")
        }
        Ghostty.shared.onChange = { [weak self] in
            guard let self, let shown = self.shown, shown.terminal.bundleId == Ghostty.bundleID,
                  Geometry.frontTerminal()?.pid == shown.terminal.pid else { return }
            let window = Geometry.cgWindow(pid: shown.terminal.pid, floating: shown.floating)
            guard window?.id == shown.window, window?.frame == shown.frame,
                  let placement = Geometry.locate(grid: shown.grid, terminal: shown.terminal, window: window?.frame).placement else { return }
            self.display(shown.rows, placement: placement)
        }
        if Geometry.frontTerminal()?.bundleId == Ghostty.bundleID { Ghostty.shared.prepare() }
        self.server = server
        caret.send = server.send
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), Geometry.axTimeout)
        Caret.apply { _ in }
        for number in [SIGINT, SIGTERM] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { NSApp.terminate(nil) }
            source.resume()
            signals.append(source)
        }
        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(appActivated(_:)),
            name: NSWorkspace.didActivateApplicationNotification,
            object: nil
        )
    }

    func applicationWillTerminate(_ notification: Notification) {
        unlink(Self.socketPath)
    }

    private func fail(_ message: String) -> Never {
        FileHandle.standardError.write("figxit-helper: \(message)\n".data(using: .utf8)!)
        if ProcessInfo.processInfo.environment["FIGXIT_HELPER_SOCK"] == nil {
            let alert = NSAlert()
            alert.messageText = "Figxit could not start"
            alert.informativeText = message
            NSApp.activate(ignoringOtherApps: true)
            alert.runModal()
        }
        exit(1)
    }

    private func watch() {
        guard watcher == nil else { return }
        watcher = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in self?.checkWindow() }
    }

    private func closed(_ client: Int32) {
        caret.closed(client)
        guard client == shownBy, let id = shown?.id else { return }
        dismiss(id)
    }

    private func forget() {
        shown = nil
        watcher?.invalidate()
        watcher = nil
        stopObserving()
    }

    private func report(_ event: String, _ id: Int, dropped: Int? = nil, rows: Int? = nil) {
        guard let data = try? encoder.encode(PopupEvent(event: event, id: id, dropped: dropped, rows: rows)) else { return }
        server?.broadcast(data)
    }

    private func dismiss(_ id: Int) {
        forget()
        popup.hide()
        report("hidden", id)
    }

    private func observe(pid: pid_t) {
        guard AXIsProcessTrusted() else { return }
        let app = AXUIElementCreateApplication(pid)
        if observerPid != pid {
            stopObserving()
            var created: AXObserver?
            let callback: AXObserverCallback = { _, element, notification, refcon in
                guard let refcon = refcon else { return }
                Unmanaged<AppDelegate>.fromOpaque(refcon).takeUnretainedValue().axChanged(notification as String, element)
            }
            guard AXObserverCreate(pid, callback, &created) == .success, let observer = created else { return }
            let refcon = Unmanaged.passUnretained(self).toOpaque()
            for name in [kAXFocusedUIElementChangedNotification, kAXFocusedWindowChangedNotification, kAXWindowMovedNotification, kAXWindowResizedNotification] {
                AXObserverAddNotification(observer, app, name as CFString, refcon)
            }
            CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
            self.observer = observer
            observerPid = pid
        }
        if focused == nil { focused = Geometry.axElement(app, kAXFocusedUIElementAttribute) }
    }

    private var observerPid: pid_t = 0

    private func stopObserving() {
        if let observer = observer {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
        }
        observer = nil
        observerPid = 0
        focused = nil
    }

    private func axChanged(_ name: String, _ element: AXUIElement) {
        guard let shown = shown else { return }
        if name == kAXFocusedUIElementChangedNotification as String, let focused = focused, !CFEqual(focused, element) {
            let id = shown.id
            let app = AXUIElementCreateApplication(shown.terminal.pid)
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.focusSettle) { [weak self] in
                guard let self = self, self.shown?.id == id, let focused = self.focused else { return }
                if let now = Geometry.axElement(app, kAXFocusedUIElementAttribute), CFEqual(now, focused) { return }
                self.dismiss(id)
            }
            return
        }
        checkWindow()
    }

    private static let focusSettle: TimeInterval = 0.1

    private func checkWindow() {
        guard let shown = shown else { return forget() }
        let terminal = shown.terminal
        if Geometry.frontTerminal()?.pid != terminal.pid {
            guard shown.floating else { return }
            guard Geometry.focusedApp() == terminal.pid else { return dismiss(shown.id) }
        }
        let current = Geometry.cgWindow(pid: terminal.pid, floating: shown.floating)
        let follow = Geometry.follow(current, window: shown.window, frame: shown.frame, grid: shown.grid, terminal: terminal)
        self.shown?.frame = current?.frame
        switch follow {
        case .kept: break
        case .hidden: dismiss(shown.id)
        case .caret: placeAtCaret()
        case .placed(let placement): display(shown.rows, placement: placement)
        }
    }

    private func host(_ pid: pid_t) -> Terminal? {
        if let known = hosts[pid] { return known }
        let found = Geometry.host(of: pid)
        hosts = hosts.filter { Geometry.isRunning(Int($0.key)) }
        hosts[pid] = .some(found)
        return found
    }

    private func offer(_ offer: Offer) {
        switch offer {
        case .pane, .floating: Install.mark(Install.splitFlag)
        case .tree: Install.mark(Install.editorFlag)
        }
    }

    private func display(_ rows: Rows, placement: Placement) {
        popup.show(rows, placement: placement)
        if let shown, let frame = popup.lastFrame {
            geometry = PopupGeometry(terminal: shown.terminal, grid: shown.grid, placement: placement, popup: frame)
        }
    }

    private func open(_ id: Int, _ placement: Placement) {
        guard let shown = shown else { return }
        let fitted = popup.fitting(shown.rows, placement: placement, lines: shown.grid.rows)
        self.shown?.rows = fitted
        display(fitted, placement: placement)
        report("shown", id, dropped: fitted.first - shown.rows.first, rows: fitted.items.count)
    }

    private func placeAtCaret() {
        guard let id = shown?.id else { return }
        caret.ask { [weak self] rect in
            guard let self = self, let shown = self.shown, shown.id == id else { return }
            guard let rect = rect, Geometry.frontTerminal()?.pid == shown.terminal.pid else { return self.dismiss(id) }
            self.open(id, Caret.placement(grid: shown.grid, caret: shown.caret, rect: rect))
        }
    }

    @objc private func appActivated(_ note: Notification) {
        let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        if app?.bundleIdentifier == Ghostty.bundleID { Ghostty.shared.prepare() }
        guard let shown = shown, Self.hidesPopup(shown: shown.terminal.pid, activated: app?.processIdentifier) else { return }
        dismiss(shown.id)
    }

    static func hidesPopup(shown: pid_t?, activated: pid_t?) -> Bool {
        guard let shown = shown else { return false }
        return activated != shown
    }

    func handle(_ line: Data, from client: Int32) -> Data? {
        guard let request = try? decoder.decode(Request.self, from: line) else {
            if let id = (try? decoder.decode(RequestID.self, from: line))?.id { dismiss(id) }
            return try? encoder.encode(StatusReply(ok: false, error: "bad request", placement: nil))
        }
        switch request.cmd {
        case "show":
            guard let grid = request.grid, let items = request.items else {
                return try? encoder.encode(StatusReply(ok: false, error: "show needs grid and items", placement: nil))
            }
            let id = request.id ?? 0
            let rows = Rows(items: items, longest: request.longest, note: request.note, selected: request.selected ?? 0, first: request.first ?? 0, total: request.total ?? items.count, fixed: request.fixed ?? false)
            let target: Target
            var placement: Placement?
            let outcome = Geometry.show(Geometry.target(pid: request.pid, client: request.client, seen: seen, host: host), grid: grid, offer: offer)
            (seen, hosts) = Geometry.remember(outcome, pid: request.pid, seen: seen, hosts: hosts)
            switch outcome {
            case .refused(let refusal):
                dismiss(id)
                return try? encoder.encode(StatusReply(ok: false, error: refusal.rawValue, placement: nil))
            case .caret(let found):
                target = found
            case .placed(let found, let placed):
                target = found
                placement = placed
            }
            shown = (target.terminal, target.floating, target.window?.id, target.window?.frame, grid, rows, request.caret ?? 0, id)
            shownBy = client
            watch()
            guard let placement = placement else {
                placeAtCaret()
                return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
            }
            observe(pid: target.terminal.pid)
            open(id, placement)
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: placement))
        case "select":
            guard let selected = request.selected, shown != nil else {
                return try? encoder.encode(StatusReply(ok: false, error: "nothing shown", placement: nil))
            }
            shown?.rows.selected = selected
            popup.select(selected)
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
        case "hide":
            forget()
            popup.hide()
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
        case "geometry":
            guard let geometry else { return Data("{}".utf8) }
            return try? encoder.encode(geometry)
        case "probe":
            return try? encoder.encode(Geometry.probe(grid: request.grid))
        case "apply":
            Caret.apply { [weak self] error in
                self?.server?.send((try? self?.encoder.encode(StatusReply(ok: error == nil, error: error, placement: nil))) ?? Data(), to: client)
            }
            return nil
        case "access":
            Access.request()
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
        case "input":
            caret.input = client
            return nil
        case "caret":
            if let reply = try? decoder.decode(CaretReply.self, from: line) { caret.received(reply, from: client) }
            return nil
        case "quit":
            popup.hide()
            DispatchQueue.main.async { NSApp.terminate(nil) }
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
        default:
            return try? encoder.encode(StatusReply(ok: false, error: "unknown cmd", placement: nil))
        }
    }
}

func snapshot(itemsPath: String, outPath: String, dark: Bool, scale: CGFloat, note: String?) -> Never {
    guard let data = FileManager.default.contents(atPath: itemsPath),
          let items = try? JSONDecoder().decode([Item].self, from: data)
    else { exit(2) }
    let rows = Rows(items: items, note: note, selected: 0, first: 0, total: items.count)
    let view = ListView(frame: NSRect(origin: .zero, size: ListView.size(for: items, note: note)))
    view.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    view.fill(rows, column: ListView.column(for: items, metrics: view.metrics))
    view.background = dark ? NSColor(white: 0.16, alpha: 1) : NSColor(white: 0.93, alpha: 1)
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * scale), pixelsHigh: Int(view.bounds.height * scale),
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    ) else { exit(3) }
    rep.size = view.bounds.size
    view.appearance?.performAsCurrentDrawingAppearance {
        view.cacheDisplay(in: view.bounds, to: rep)
    }
    guard let png = rep.representation(using: .png, properties: [:]) else { exit(4) }
    FileManager.default.createFile(atPath: outPath, contents: png)
    exit(0)
}

let app = NSApplication.shared
if CommandLine.arguments.count == 2, CommandLine.arguments[1] == "uninstall" {
    Caret.turnOff()
    try? SMAppService.mainApp.unregister()
    UserDefaults.standard.removePersistentDomain(forName: "dev.figxit.helper")
    exit(0)
}
if CommandLine.arguments.count >= 4, CommandLine.arguments[1] == "snapshot" {
    snapshot(
        itemsPath: CommandLine.arguments[2],
        outPath: CommandLine.arguments[3],
        dark: CommandLine.arguments.count > 4 && CommandLine.arguments[4] == "dark",
        scale: CommandLine.arguments.count > 5 ? CGFloat(Double(CommandLine.arguments[5]) ?? 2) : 2,
        note: CommandLine.arguments.count > 6 ? CommandLine.arguments[6] : nil
    )
}
if CommandLine.arguments.count >= 6, CommandLine.arguments[1] == "snapshot-scene" {
    guard let data = FileManager.default.contents(atPath: CommandLine.arguments[2]),
          let items = try? JSONDecoder().decode([Item].self, from: data)
    else { exit(2) }
    let dark = CommandLine.arguments.count > 6 && CommandLine.arguments[6] == "dark"
    let done = Scene.render(items: items, buffer: CommandLine.arguments[4], folder: CommandLine.arguments[5], dark: dark, outPath: CommandLine.arguments[3])
    exit(done ? 0 : 1)
}
if CommandLine.arguments.count >= 2, CommandLine.arguments[1] == "select-input" {
    exit(Caret.select(enable: CommandLine.arguments.count > 2 && CommandLine.arguments[2] == "enable") ? 0 : 1)
}
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
