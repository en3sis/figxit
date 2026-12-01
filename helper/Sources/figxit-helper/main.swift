import AppKit
import ApplicationServices

final class EngineSupervisor {
    private let url: URL
    private var child: pid_t = 0
    private var retry: DispatchWorkItem?
    private var failures = 0
    private var duplicate = false
    private var stopping = false
    var paused: Bool { stopping }
    var running: Bool { child != 0 }
    var gaveUp: Bool { failures >= 5 && !duplicate }
    var onChange: (() -> Void)?
    var onStop: (() -> Void)?

    init?(url: URL? = Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("figxit-engine")) {
        guard ProcessInfo.processInfo.environment["FIGXIT_NO_ENGINE"] == nil, let url = url,
              FileManager.default.isExecutableFile(atPath: url.path)
        else { return nil }
        self.url = url
    }

    func start() {
        guard child == 0 else { return }
        retry?.cancel()
        let started = Date()
        guard let pid = spawn() else { return exited(after: 0) }
        child = pid
        onChange?()
        let source = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
        source.setEventHandler { [weak self] in
            source.cancel()
            var status: Int32 = 0
            waitpid(pid, &status, 0)
            guard let self = self, self.child == pid else { return }
            self.child = 0
            self.exited(after: Date().timeIntervalSince(started), code: status >> 8)
        }
        source.resume()
    }

    private func spawn() -> pid_t? {
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        var all = sigset_t()
        var none = sigset_t()
        sigfillset(&all)
        sigemptyset(&none)
        posix_spawnattr_setsigdefault(&attributes, &all)
        posix_spawnattr_setsigmask(&attributes, &none)
        posix_spawnattr_setpgroup(&attributes, 0)
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETPGROUP))
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0)
        var environment = ProcessInfo.processInfo.environment
        environment["FIGXIT_PARENT"] = String(getpid())
        let arguments = [url.path, "daemon"].map { strdup($0) } + [nil]
        let variables = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer { (arguments + variables).forEach { free($0) } }
        var pid: pid_t = 0
        return posix_spawn(&pid, url.path, &actions, &attributes, arguments, variables) == 0 ? pid : nil
    }

    private func exited(after seconds: TimeInterval, code: Int32 = 0) {
        defer { onChange?() }
        guard !stopping else { return }
        duplicate = code == 3
        if !duplicate { onStop?() }
        failures = seconds < 5 ? failures + 1 : 0
        guard failures < 5 else { return }
        let retry = DispatchWorkItem { [weak self] in self?.start() }
        self.retry = retry
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5 * pow(2, Double(failures)), execute: retry)
    }

    func stop() {
        stopping = true
        retry?.cancel()
        terminate()
        onStop?()
    }

    func quit() {
        let pid = child
        stop()
        guard pid != 0 else { return }
        let deadline = Date() + 1
        while Date() < deadline {
            if waitpid(pid, nil, WNOHANG) != 0 { return }
            usleep(10_000)
        }
        kill(pid, SIGKILL)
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
        if child != 0 { terminate() } else { start() }
    }

    private func terminate() {
        let pid = child
        guard pid != 0 else { return }
        kill(pid, SIGTERM)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            if self?.child == pid { kill(pid, SIGKILL) }
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let engine = EngineSupervisor()
    private var signals: [DispatchSourceSignal] = []
    private var status: StatusController?
    private let popup = PopupController()
    private var shown: (pid: pid_t, window: Int?, frame: CGRect?, grid: Grid, items: [Item], selected: Int, caret: Int)?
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
        engine?.onStop = { [weak self] in
            self?.forget()
            self?.popup.hide()
            self?.server?.broadcast(Data(#"{"event":"hidden"}"#.utf8))
        }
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
        engine?.quit()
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
        guard shown != nil else { return }
        if name == kAXFocusedUIElementChangedNotification as String, let focused = focused, !CFEqual(focused, element) {
            forget()
            popup.hide()
            server?.broadcast(Data(#"{"event":"hidden"}"#.utf8))
            return
        }
        checkWindow()
    }

    private func checkWindow() {
        guard let shown = shown else { return forget() }
        guard let terminal = Geometry.frontTerminal(), terminal.pid == shown.pid else { return }
        let current = Geometry.cgWindow(pid: shown.pid)
        if current?.id != shown.window {
            forget()
            popup.hide()
            server?.broadcast(Data(#"{"event":"hidden"}"#.utf8))
            return
        }
        guard current?.frame != shown.frame else { return }
        self.shown?.frame = current?.frame
        if Caret.handles(terminal) { return placeAtCaret() }
        if let placement = Geometry.locate(grid: shown.grid, terminal: terminal, window: current?.frame).placement {
            popup.show(items: shown.items, selected: shown.selected, placement: placement)
        }
    }

    private func placeAtCaret() {
        caret.ask { [weak self] rect in
            guard let self = self, let shown = self.shown, let rect = rect,
                  Geometry.frontTerminal()?.pid == shown.pid
            else {
                self?.forget()
                self?.popup.hide()
                self?.server?.broadcast(Data(#"{"event":"hidden"}"#.utf8))
                return
            }
            self.popup.show(items: shown.items, selected: shown.selected, placement: Caret.placement(grid: shown.grid, caret: shown.caret, rect: rect))
        }
    }

    @objc private func appActivated(_ note: Notification) {
        let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        guard let shown = shown, let app = app, app.processIdentifier == shown.pid,
              let terminal = Geometry.frontTerminal()
        else { return popup.hide() }
        if Caret.handles(terminal) { return placeAtCaret() }
        guard let placement = Geometry.placement(grid: shown.grid, terminal: terminal) else { return popup.hide() }
        popup.show(items: shown.items, selected: shown.selected, placement: placement)
    }

    private func handle(_ line: Data) -> Data? {
        guard let request = try? decoder.decode(Request.self, from: line) else {
            return try? encoder.encode(StatusReply(ok: false, error: "bad request", placement: nil))
        }
        switch request.cmd {
        case "show":
            guard let grid = request.grid, let items = request.items else {
                return try? encoder.encode(StatusReply(ok: false, error: "show needs grid and items", placement: nil))
            }
            let terminal = Geometry.frontTerminal()
            let window = terminal.flatMap { Geometry.cgWindow(pid: $0.pid) }
            if let terminal = terminal, Caret.handles(terminal) {
                shown = (terminal.pid, window?.id, window?.frame, grid, items, request.selected ?? 0, request.caret ?? 0)
                watch()
                placeAtCaret()
                return try? encoder.encode(StatusReply(ok: true, error: nil, placement: nil))
            }
            let located = terminal.map { Geometry.locate(grid: grid, terminal: $0, window: window?.frame) }
            guard let terminal = terminal, let placement = located?.placement else {
                if located?.split == true, !AXIsProcessTrusted() { status?.splitWithoutAccess() }
                forget()
                popup.hide()
                server?.broadcast(Data(#"{"event":"hidden"}"#.utf8))
                return try? encoder.encode(StatusReply(ok: false, error: "no terminal window", placement: nil))
            }
            shown = (terminal.pid, window?.id, window?.frame, grid, items, request.selected ?? 0, request.caret ?? 0)
            watch()
            observe(pid: terminal.pid)
            popup.show(items: items, selected: request.selected ?? 0, placement: placement)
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
