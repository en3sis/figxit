import AppKit
import ApplicationServices

enum Install {
    static var stateDir: String {
        (AppDelegate.socketPath as NSString).deletingLastPathComponent
    }

    static var stoppedFlag: String { stateDir + "/stopped" }
    static var splitFlag: String { stateDir + "/split-pane" }
    static var editorFlag: String { stateDir + "/editor-tree" }

    static func mark(_ path: String) {
        FileManager.default.createFile(atPath: path, contents: nil)
    }

    static func markStopped(_ stopped: Bool) {
        if stopped { mark(stoppedFlag) } else { try? FileManager.default.removeItem(atPath: stoppedFlag) }
    }
}

enum Access {
    static func request() {
        let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        if AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary) { return }
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }
}

enum Config {
    private static var cache: (stamp: [Date?], values: [String: String])?

    static var files: [String] {
        let env = ProcessInfo.processInfo.environment
        let system = env["FIGXIT_SYSTEM_CONFIG"] ?? "/etc/figxit/config"
        if let user = env["FIGXIT_CONFIG"] { return [system, user] }
        let base = env["XDG_CONFIG_HOME"].flatMap { $0.hasPrefix("/") ? $0 : nil } ?? NSHomeDirectory() + "/.config"
        return [system, base + "/figxit/config"]
    }

    static func parse(_ text: String) -> [String: String] {
        var values: [String: String] = [:]
        for raw in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""
            let parts = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
            if parts.count == 2, !parts[0].isEmpty { values[parts[0]] = parts[1] }
        }
        return values
    }

    static func value(_ key: String) -> String? {
        let stamp = files.map { (try? FileManager.default.attributesOfItem(atPath: $0)[.modificationDate]) as? Date }
        if cache?.stamp != stamp {
            var values: [String: String] = [:]
            for file in files {
                guard let text = try? String(contentsOfFile: file, encoding: .utf8) else { continue }
                values.merge(parse(text)) { _, new in new }
            }
            cache = (stamp, values)
        }
        return cache?.values[key]
    }

    static func on(_ key: String) -> Bool { value(key) == "on" }
}
