import XCTest
@testable import figxit_helper

final class IconStoreTests: XCTestCase {
    func testBrandIconNameCannotLeaveTheIconFolder() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let icons = folder.appendingPathComponent("icons")
        try FileManager.default.createDirectory(at: icons, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let svg = #"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>"#
        try svg.write(to: icons.appendingPathComponent("inside.svg"), atomically: true, encoding: .utf8)
        try svg.write(to: folder.appendingPathComponent("outside.svg"), atomically: true, encoding: .utf8)
        setenv("FIGXIT_ICONS", icons.path, 1)

        XCTAssertNotNil(IconStore.glyph("brand:inside"))
        XCTAssertNil(IconStore.glyph("brand:../outside"))
    }
}
