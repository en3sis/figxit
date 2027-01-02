import Foundation

final class Ghostty {
    static let bundleID = "com.mitchellh.ghostty"
    static let shared = Ghostty()

    var onChange: (() -> Void)?
    private var loading = false
    private var retryAfter = Date.distantPast
    private let roots: [URL]
    private let read: () -> String?
    private var files: [URL] = []
    private struct Stamp: Equatable {
        let inode: ino_t
        let seconds: Int
        let nanos: Int

        init?(_ file: URL) {
            var info = stat()
            guard stat(file.path, &info) == 0 else { return nil }
            inode = info.st_ino
            seconds = info.st_mtimespec.tv_sec
            nanos = info.st_mtimespec.tv_nsec
        }
    }

    private var stamps: [Stamp?] = []
    private var x = 2.0
    private var y = 2.0
    private var balance: String?

    init(files: [URL] = Ghostty.configFiles, read: @escaping () -> String? = Ghostty.showConfig) {
        roots = files
        self.read = read
    }

    private static var configFiles: [URL] {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let config = ProcessInfo.processInfo.environment["XDG_CONFIG_HOME"].map { URL(fileURLWithPath: $0) } ?? home.appendingPathComponent(".config")
        return [home.appendingPathComponent("Library/Application Support/\(bundleID)"), config.appendingPathComponent("ghostty")].flatMap {
            [$0.appendingPathComponent("config.ghostty"), $0.appendingPathComponent("config")]
        }
    }

    private static func showConfig() -> String? {
        let process = Process()
        let pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: ProcessInfo.processInfo.environment["FIGXIT_GHOSTTY"] ?? "/Applications/Ghostty.app/Contents/MacOS/ghostty")
        process.arguments = ["+show-config"]
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        process.standardInput = FileHandle.nullDevice
        do { try process.run() } catch { return nil }
        DispatchQueue.global().asyncAfter(deadline: .now() + 1) {
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
        }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return process.terminationStatus == 0 ? String(decoding: data, as: UTF8.self) : nil
    }

    private func apply(_ config: String) {
        files = roots
        x = 2
        y = 2
        balance = nil
        for line in config.split(separator: "\n") {
            let pair = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
            guard pair.count == 2 else { continue }
            let value = pair[1]
            switch pair[0] {
            case "window-padding-x", "window-padding-y":
                guard let first = value.split(separator: ",").first, let points = UInt16(first) else { continue }
                if pair[0] == "window-padding-x" { x = Double(points) } else { y = Double(points) }
            case "window-padding-balance": balance = ["true", "equal"].contains(value) ? value : nil
            case "config-file": files.append(URL(fileURLWithPath: value))
            default: break
            }
        }
        stamps = files.map(Stamp.init)
    }

    func prepare() {
        guard !loading, Date() >= retryAfter, files.isEmpty || files.map(Stamp.init) != stamps else { return }
        loading = true
        let watched = files.isEmpty ? roots : files
        let before = watched.map(Stamp.init)
        DispatchQueue.global(qos: .userInitiated).async {
            let config = self.read()
            DispatchQueue.main.async {
                self.loading = false
                guard let config else {
                    self.retryAfter = Date().addingTimeInterval(5)
                    return
                }
                guard watched.map(Stamp.init) == before else { return self.prepare() }
                self.apply(config)
                self.onChange?()
            }
        }
    }

    func padded(_ grid: Grid) -> Grid {
        guard grid.padX == nil, grid.padY == nil, grid.balance == nil else { return grid }
        prepare()
        var result = grid
        result.padX = x
        result.padY = y
        result.balance = balance
        return result
    }
}
