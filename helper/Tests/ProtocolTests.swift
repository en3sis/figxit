import XCTest
@testable import figxit_helper

final class ProtocolTests: XCTestCase {
    func testShowCarriesTheIdTheEngineGaveIt() throws {
        let line = Data(#"{"cmd":"show","id":7,"grid":{"cols":120,"rows":30,"col":4,"row":2},"items":[{"label":"deploy"}],"selected":-1,"caret":3}"#.utf8)
        XCTAssertEqual(try JSONDecoder().decode(Request.self, from: line).id, 7)
    }

    func testShownAndHiddenEventsCarryTheShowId() throws {
        for name in ["shown", "hidden"] {
            let data = try JSONEncoder().encode(PopupEvent(event: name, id: 7))
            let event = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            XCTAssertEqual(event["event"] as? String, name)
            XCTAssertEqual(event["id"] as? Int, 7)
            XCTAssertEqual(event.count, 2)
        }
        let hidden = String(decoding: try JSONEncoder().encode(PopupEvent(event: "hidden", id: 7)), as: UTF8.self)
        XCTAssertTrue(hidden.contains(#""event":"hidden""#))
    }

    func testAShowTheHelperCannotReadStillGivesItsId() {
        let line = Data(#"{"cmd":"show","id":9,"grid":{"cols":100000000000000000000,"rows":30,"col":4,"row":2},"items":[{"label":"deploy"}]}"#.utf8)
        XCTAssertNil(try? JSONDecoder().decode(Request.self, from: line))
        XCTAssertEqual(try? JSONDecoder().decode(RequestID.self, from: line).id, 9)
    }
}
