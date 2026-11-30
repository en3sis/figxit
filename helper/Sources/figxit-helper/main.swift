import AppKit
import ApplicationServices

final class EngineSupervisor {
    private let url: URL
    private var process: Process?
    private var failures = 0
    private var stopping = false
    var paused: Bool { stopping }
    var running: Bool { process != nil }
    var onChange: (() -> Void)?

    init?() {
        guard ProcessInfo.processInfo.environment["FIGXIT_NO_ENGINE"] == nil,
              let directory = Bundle.main.executableURL?.deletingLastPathComponent()
        else { return nil }
        let url = directory.appendingPathComponent("figxit-engine")
        guard FileManager.default.isExecutableFile(atPath: url.path) else { return nil }
        self.url = url
    }

    func start() {
        let process = Process()
        process.executableURL = url
        process.arguments = ["daemon"]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let started = Date()
        process.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async { self?.exited(after: Date().timeIntervalSince(started)) }
        }
        do {
            try process.run()
            self.process = process
            onChange?()
        } catch {
            exited(after: 0)
        }
    }

    private func exited(after seconds: TimeInterval) {
        process = nil
        onChange?()
        guard !stopping else { return }
        failures = seconds < 5 ? failures + 1 : 0
        guard failures < 5 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5 * pow(2, Double(failures))) { [weak self] in
            guard let self = self, !self.stopping else { return }
            self.start()
        }
    }

    func stop() {
        stopping = true
        process?.terminate()
    }

    func resume() {
        guard stopping else { return }
        stopping = false
        failures = 0
        start()
    }

    func restart() {
        guard !stopping else { return }
        failures = 0
        if let process = process { process.terminate() } else { start() }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let engine = EngineSupervisor()
    private var signals: [DispatchSourceSignal] = []
    private var status: StatusController?
    private let popup = PopupController()
    private var shown: (terminal: Terminal, floating: Bool, window: Int?, frame: CGRect?, grid: Grid, items: [Item], selected: Int, caret: Int, id: Int)?
    private var seen: [Int: (window: Int?, floating: Bool)] = [:]
    private var hosts: [pid_t: Terminal?] = [:]
    private let caret = CaretClient()
    private var watcher: Timer?
    private var observer: AXObserver?
    private var focused: AXUIElement?
    private var server: SocketServer?
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    static var socketPath: String {
        if let override = ProcessInfo.processInfo.environment["FIGXIT_HELPER_SOCK"] { return override }
        return NSHomeDirectory() + "/.local/state/figxit/helper.sock"
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let server = SocketServer(path: Self.socketPath) { [weak self] line in self?.handle(line) }
        if server.alreadyRunning() { exit(0) }
        guard server.start() else {
            FileHandle.standardError.write("figxit-helper: cannot listen on \(Self.socketPath)\n".data(using: .utf8)!)
            exit(1)
        }
        self.server = server
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), Geometry.axTimeout)
        if engine != nil { Install.markStopped(false) }
        Caret.refresh()
        engine?.start()
        if ProcessInfo.processInfo.environment["FIGXIT_HELPER_SOCK"] == nil {
            status = StatusController(engine: engine)
            if CommandLine.arguments.contains("--show-menu-bar") {
                status?.showIconAndSettings()
            }
            if engine != nil {
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
                    self?.status?.showSetup(onlyIfNeeded: true)
                }
            }
        }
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
        engine?.stop()
        unlink(Self.socketPath)
    }

    private func watch() {
        guard watcher == nil else { return }
        watcher = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in self?.checkWindow() }
    }

    private func forget() {
        shown = nil
        watcher?.invalidate()
        watcher = nil
        stopObserving()
    }

    private func report(_ event: String, _ id: Int) {
        guard let data = try? encoder.encode(PopupEvent(event: event, id: id)) else { return }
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
            return dismiss(shown.id)
        }
        checkWindow()
    }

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
        case .placed(let placement): popup.show(items: shown.items, selected: shown.selected, placement: placement)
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
        case .pane: status?.splitWithoutAccess()
        case .floating: status?.splitWithoutAccess(note: "The popup is hidden in this terminal window. Click Allow… on Panes and editors.")
        case .tree: status?.editorWithoutTree()
        }
    }

    private func placeAtCaret() {
        guard let id = shown?.id else { return }
        caret.ask { [weak self] rect in
            guard let self = self, let shown = self.shown, shown.id == id else { return }
            guard let rect = rect, Geometry.frontTerminal()?.pid == shown.terminal.pid else { return self.dismiss(id) }
            self.popup.show(items: shown.items, selected: shown.selected, placement: Caret.placement(grid: shown.grid, caret: shown.caret, rect: rect))
            self.report("shown", id)
        }
    }

    @objc private func appActivated(_ note: Notification) {
        let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        guard let shown = shown, let app = app, app.processIdentifier == shown.terminal.pid,
              let terminal = Geometry.frontTerminal()
        else { return popup.hide() }
        if Caret.handles(terminal) { return placeAtCaret() }
        guard let placement = Geometry.placement(grid: shown.grid, terminal: terminal) else { return dismiss(shown.id) }
        popup.show(items: shown.items, selected: shown.selected, placement: placement)
    }

    private func handle(_ line: Data) -> Data? {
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
            shown = (target.terminal, target.floating, target.window?.id, target.window?.frame, grid, items, request.selected ?? 0, request.caret ?? 0, id)
            watch()
            guard let placement = placement else {
                placeAtCaret()
                return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
            }
            observe(pid: target.terminal.pid)
            popup.show(items: items, selected: request.selected ?? 0, placement: placement)
            report("shown", id)
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: placement))
        case "select":
            guard let selected = request.selected, shown != nil else {
                return try? encoder.encode(StatusReply(ok: false, error: "nothing shown", placement: nil))
            }
            shown?.selected = selected
            popup.select(selected)
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
        case "hide":
            forget()
            popup.hide()
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
        case "probe":
            return try? encoder.encode(Geometry.probe(grid: request.grid))
        case "open":
            status?.showIconAndSettings()
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
        case "quit":
            Install.markStopped(true)
            popup.hide()
            DispatchQueue.main.async { NSApp.terminate(nil) }
            return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
        default:
            return try? encoder.encode(StatusReply(ok: false, error: "unknown cmd", placement: nil))
        }
    }
}

func snapshot(itemsPath: String, outPath: String, dark: Bool, scale: CGFloat) -> Never {
    guard let data = FileManager.default.contents(atPath: itemsPath),
          let items = try? JSONDecoder().decode([Item].self, from: data)
    else { exit(2) }
    let view = ListView(frame: NSRect(origin: .zero, size: ListView.size(for: items)))
    view.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    view.items = items
    view.selected = 0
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
if CommandLine.arguments.count >= 4, CommandLine.arguments[1] == "snapshot" {
    snapshot(
        itemsPath: CommandLine.arguments[2],
        outPath: CommandLine.arguments[3],
        dark: CommandLine.arguments.count > 4 && CommandLine.arguments[4] == "dark",
        scale: CommandLine.arguments.count > 5 ? CGFloat(Double(CommandLine.arguments[5]) ?? 2) : 2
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
if CommandLine.arguments.count >= 3, CommandLine.arguments[1] == "snapshot-setup" {
    let dark = CommandLine.arguments.count > 3 && CommandLine.arguments[3] == "dark"
    exit(SetupWindow().render(to: CommandLine.arguments[2], dark: dark) ? 0 : 1)
}
if CommandLine.arguments.count >= 3, CommandLine.arguments[1] == "snapshot-settings" {
    let settings = SettingsWindow()
    exit(settings.render(to: CommandLine.arguments[2]) ? 0 : 1)
}
if CommandLine.arguments.count >= 3, CommandLine.arguments[1] == "snapshot-about" {
    let dark = CommandLine.arguments.count > 3 && CommandLine.arguments[3] == "dark"
    exit(AboutWindow().render(to: CommandLine.arguments[2], dark: dark) ? 0 : 1)
}
if CommandLine.arguments.count >= 3, CommandLine.arguments[1] == "snapshot-doctor" {
    exit(DoctorWindow().render(to: CommandLine.arguments[2]) ? 0 : 1)
}
if CommandLine.arguments.count >= 2, CommandLine.arguments[1] == "select-input" {
    exit(Caret.select(enable: CommandLine.arguments.count > 2 && CommandLine.arguments[2] == "enable") ? 0 : 1)
}
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
