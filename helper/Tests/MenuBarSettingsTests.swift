import XCTest
@testable import figxit_helper

final class MenuBarSettingsTests: XCTestCase {
    func testIconDefaultsToVisibleAndRemembersBothChoices() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let standard = Install.defaults
        Install.defaults = try XCTUnwrap(UserDefaults(suiteName: dir.appendingPathComponent("defaults").path))
        defer {
            Install.defaults = standard
            try? FileManager.default.removeItem(at: dir)
        }
        XCTAssertTrue(Install.showMenuBarIcon)
        Install.showMenuBarIcon = false
        XCTAssertFalse(Install.showMenuBarIcon)
        Install.showMenuBarIcon = true
        XCTAssertTrue(Install.showMenuBarIcon)
    }
}
