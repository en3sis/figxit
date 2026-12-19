import AppKit
import Carbon
import figxit_caret

enum Caret {
    static let sourceID = "dev.figxit.inputmethod.caret"
    static let inputBundleID = "dev.figxit.inputmethod.caret"
    static let apps = caretApps

    static var bundled: URL {
        Bundle.main.bundleURL.appendingPathComponent("Contents/Library/Input Methods/FigxitInput.app")
    }

    static var installed: URL {
        URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Input Methods/FigxitInput.app")
    }

    static var wanted: Bool {
        Config.on("zed-terminals")
    }

    static func apply(_ done: @escaping (String?) -> Void) {
        guard wanted else {
            turnOff()
            return done(nil)
        }
        if FileManager.default.fileExists(atPath: installed.path) {
            refresh()
            return done(nil)
        }
        turnOn(done)
    }

    static func handles(_ terminal: Terminal) -> Bool {
        wanted && apps.contains(terminal.bundleId ?? "")
    }

    static func sources() -> [TISInputSource] {
        let filter = [kTISPropertyInputSourceID as String: sourceID] as CFDictionary
        return (TISCreateInputSourceList(filter, true)?.takeRetainedValue() as? [TISInputSource]) ?? []
    }

    static func turnOn(_ done: @escaping (String?) -> Void) {
        guard FileManager.default.fileExists(atPath: bundled.path) else {
            return done("This build of Figxit has no input method.")
        }
        let manager = FileManager.default
        try? manager.removeItem(at: installed)
        do {
            try manager.createDirectory(at: installed.deletingLastPathComponent(), withIntermediateDirectories: true)
            try manager.createSymbolicLink(at: installed, withDestinationURL: bundled)
        } catch {
            return done(error.localizedDescription)
        }
        guard TISRegisterInputSource(installed as CFURL) == noErr, let source = sources().first else {
            return done("macOS did not accept the input method.")
        }
        TISEnableInputSource(source)
        finish(attempts: 60, enable: true) { ok in
            done(ok ? nil : "macOS did not turn on the input method. If macOS asked to allow Figxit Input, click Allow, then turn the setting on again.")
        }
    }

    private static func finish(attempts: Int, enable: Bool, _ done: @escaping (Bool) -> Void) {
        guard attempts > 0, let executable = Bundle.main.executableURL else { return done(false) }
        let process = Process()
        process.executableURL = executable
        process.arguments = enable ? ["select-input", "enable"] : ["select-input"]
        process.terminationHandler = { process in
            DispatchQueue.main.async {
                if process.terminationStatus == 0 { return done(true) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { finish(attempts: attempts - 1, enable: false, done) }
            }
        }
        do { try process.run() } catch { done(false) }
    }

    static func select(enable: Bool) -> Bool {
        guard let source = sources().first else { return false }
        guard property(source, kTISPropertyInputSourceIsEnabled) else {
            if enable { TISEnableInputSource(source) }
            return false
        }
        return property(source, kTISPropertyInputSourceIsSelected) || TISSelectInputSource(source) == noErr
    }

    private static func property(_ source: TISInputSource, _ key: CFString) -> Bool {
        guard let raw = TISGetInputSourceProperty(source, key) else { return false }
        return CFBooleanGetValue(Unmanaged<CFBoolean>.fromOpaque(raw).takeUnretainedValue())
    }

    static func refresh() {
        guard wanted, FileManager.default.fileExists(atPath: bundled.path) else { return }
        if (try? FileManager.default.destinationOfSymbolicLink(atPath: installed.path)) != bundled.path {
            try? FileManager.default.removeItem(at: installed)
            guard (try? FileManager.default.createSymbolicLink(at: installed, withDestinationURL: bundled)) != nil else { return }
            TISRegisterInputSource(installed as CFURL)
        }
        let executable = bundled.appendingPathComponent("Contents/MacOS/figxit-input").path
        for app in NSRunningApplication.runningApplications(withBundleIdentifier: inputBundleID) where stale(pid: app.processIdentifier, executable: executable) {
            app.terminate()
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                if !app.isTerminated { app.forceTerminate() }
            }
        }
    }

    static func stale(pid: pid_t, executable: String) -> Bool {
        var info = proc_bsdinfo()
        var file = stat()
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size)) > 0, stat(executable, &file) == 0 else { return false }
        let started = Double(info.pbi_start_tvsec) + Double(info.pbi_start_tvusec) / 1_000_000
        let written = Double(file.st_ctimespec.tv_sec) + Double(file.st_ctimespec.tv_nsec) / 1_000_000_000
        return started < written
    }

    static func turnOff() {
        for source in sources() {
            TISDeselectInputSource(source)
            TISDisableInputSource(source)
        }
        try? FileManager.default.removeItem(at: installed)
        for app in NSRunningApplication.runningApplications(withBundleIdentifier: inputBundleID) {
            app.terminate()
        }
    }

    static func rect(_ reply: CaretReply, screens: [CGRect]) -> CGRect? {
        let rect = CGRect(x: reply.x, y: reply.y, width: max(reply.w, 1), height: reply.h)
        guard [reply.x, reply.y, reply.w, reply.h].allSatisfy({ $0.isFinite }), reply.w >= 0, (1...500).contains(reply.h),
              screens.contains(where: { $0.intersects(rect) }),
              let primary = screens.first
        else { return nil }
        return CGRect(x: rect.minX, y: primary.height - rect.maxY, width: rect.width, height: rect.height)
    }

    static func placement(grid: Grid, caret: Int, rect: CGRect) -> Placement {
        let scale = Geometry.screen(containing: rect)?.backingScaleFactor ?? 2
        let cellW = Geometry.cellPoints(px: grid.cellPxW, scale: scale, estimate: rect.height * 0.45)
        let x = rect.minX - CGFloat(caret) * cellW
        return Placement(
            source: "ime",
            surface: Rect(rect),
            cellW: Double(cellW),
            cellH: Double(rect.height),
            x: Double(x),
            yTop: Double(rect.minY),
            yBelow: Double(rect.maxY)
        )
    }
}

final class CaretClient {
    var input: Int32? {
        didSet { if let waiting = waiting { request(waiting.id) } }
    }
    var send: (Data, Int32) -> Void = { _, _ in }
    private var next = 0
    private var waiting: (id: Int, sent: TimeInterval, apps: Set<String>, done: [(CGRect?) -> Void], timer: Timer)?
    private let screens: () -> [CGRect]

    init(screens: @escaping () -> [CGRect] = { NSScreen.screens.map(\.frame) }) {
        self.screens = screens
    }

    func ask(_ done: @escaping (CGRect?) -> Void) {
        let now = ProcessInfo.processInfo.systemUptime
        if let waiting = waiting, now - waiting.sent < 0.05 {
            self.waiting?.done.append(done)
            return
        }
        waiting?.timer.invalidate()
        next += 1
        let id = next
        let timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: false) { [weak self] _ in self?.finish(id, nil) }
        waiting = (id, now, Caret.apps, (waiting?.done ?? []) + [done], timer)
        request(id)
    }

    private func request(_ id: Int) {
        if let input = input { send(Data(#"{"cmd":"caret","id":\#(id)}"#.utf8), input) }
    }

    func closed(_ fd: Int32) {
        if input == fd { input = nil }
    }

    func received(_ reply: CaretReply, from fd: Int32) {
        guard fd == input, let waiting = waiting, waiting.id == reply.id, waiting.apps.contains(reply.bundle),
              let rect = Caret.rect(reply, screens: screens())
        else { return }
        finish(reply.id, rect)
    }

    private func finish(_ id: Int, _ rect: CGRect?) {
        guard let waiting = waiting, waiting.id == id else { return }
        waiting.timer.invalidate()
        self.waiting = nil
        for done in waiting.done { done(rect) }
    }
}
