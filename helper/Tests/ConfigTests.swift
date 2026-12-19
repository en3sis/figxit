import XCTest
@testable import figxit_helper

final class ConfigTests: XCTestCase {
    func testReadsKeysAndSkipsCommentsAndBadLines() {
        let values = Config.parse("# popup\npopup-theme = dark\ncompact=on  # small rows\nnot a line\n")
        XCTAssertEqual(values, ["popup-theme": "dark", "compact": "on"])
    }

    func testTheUserFileWinsOverTheSystemFile() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try "compact = on\npopup-theme = light\n".write(to: dir.appendingPathComponent("system"), atomically: true, encoding: .utf8)
        try "popup-theme = dark\n".write(to: dir.appendingPathComponent("user"), atomically: true, encoding: .utf8)
        setenv("FIGXIT_SYSTEM_CONFIG", dir.appendingPathComponent("system").path, 1)
        setenv("FIGXIT_CONFIG", dir.appendingPathComponent("user").path, 1)
        defer {
            unsetenv("FIGXIT_SYSTEM_CONFIG")
            unsetenv("FIGXIT_CONFIG")
        }
        XCTAssertEqual(PopupTheme.current, .dark)
        XCTAssertTrue(Config.on("compact"))
    }
}
