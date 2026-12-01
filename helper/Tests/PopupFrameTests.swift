import XCTest
@testable import figxit_helper

final class PopupFrameTests: XCTestCase {
    private let primary: CGFloat = 1117
    private let visible = NSRect(x: 0, y: 70, width: 1728, height: 1015)
    private let size = NSSize(width: 300, height: 66)

    private func frame(x: Double, yTop: Double, yBelow: Double) -> NSRect? {
        let placement = Placement(source: "cg", surface: Rect(.zero), cellW: 8, cellH: 17, x: x, yTop: yTop, yBelow: yBelow)
        return PopupController.frame(size: size, placement: placement, primary: primary, visible: visible)
    }

    private func grid(_ json: String) throws -> Grid {
        try JSONDecoder().decode(Grid.self, from: Data(json.utf8))
    }

    func testPopupSitsBelowTheCursorLine() {
        XCTAssertEqual(frame(x: 400, yTop: 500, yBelow: 517), NSRect(x: 400, y: 532, width: 300, height: 66))
    }

    func testPopupFlipsAboveTheLineWhenThereIsNoRoomBelow() {
        XCTAssertEqual(frame(x: 1600, yTop: 1020, yBelow: 1037), NSRect(x: 1428, y: 99, width: 300, height: 66))
    }

    func testPlacementThatIsNotAFiniteNumberGivesNoFrame() {
        XCTAssertNil(frame(x: .nan, yTop: 500, yBelow: 517))
        XCTAssertNil(frame(x: -.infinity, yTop: 500, yBelow: 517))
        XCTAssertNil(frame(x: 400, yTop: .nan, yBelow: 517))
        XCTAssertNil(frame(x: 400, yTop: 500, yBelow: .infinity))
    }

    func testCursorLineOutsideTheVisibleFrameKeepsThePopupInsideIt() throws {
        for (x, yTop) in [(1e12, 1e12), (-1e12, -1e12), (400, 1.7e12), (400, -2.2e9), (400, 1100), (400, 1400)] {
            let frame = try XCTUnwrap(frame(x: x, yTop: yTop, yBelow: yTop + 17))
            XCTAssertTrue(visible.contains(frame), "\(yTop): \(frame)")
        }
    }

    func testGridOutsideItsOwnSizeIsRejected() {
        for json in [
            #"{"cols":80,"rows":24,"col":3,"row":99999999999}"#,
            #"{"cols":80,"rows":24,"col":-1,"row":3}"#,
            #"{"cols":80,"rows":24,"col":81,"row":3}"#,
            #"{"cols":0,"rows":24,"col":0,"row":3}"#,
            #"{"cols":80,"rows":10001,"col":3,"row":3}"#,
            #"{"cols":80,"rows":24,"col":3,"row":3,"padY":-4}"#,
            #"{"cols":80,"rows":24,"col":3,"row":3,"cellPxH":-17}"#,
        ] {
            XCTAssertThrowsError(try grid(json), json)
        }
        XCTAssertThrowsError(try JSONDecoder().decode(Request.self, from: Data(#"{"cmd":"show","grid":{"cols":80,"rows":24,"col":3,"row":99999999999},"items":[]}"#.utf8)))
    }

    func testGridWithTheCursorAfterTheLastColumnIsAccepted() throws {
        XCTAssertEqual(try grid(#"{"cols":80,"rows":24,"col":80,"row":23,"cellPxW":8,"cellPxH":17,"padX":2,"padY":2}"#).col, 80)
    }

    func testGridWithASizeThatIsNotAFiniteNumberIsInvalid() {
        XCTAssertFalse(Grid.valid(Grid(cols: 80, rows: 24, col: 3, row: 3, cellPxW: 8, cellPxH: .nan, padX: 0, padY: 0, pane: true, right: nil)))
        XCTAssertFalse(Grid.valid(Grid(cols: 80, rows: 24, col: 3, row: 3, cellPxW: 8, cellPxH: 17, padX: .infinity, padY: 0, pane: true, right: nil)))
        XCTAssertTrue(Grid.valid(Grid(cols: 80, rows: 24, col: 3, row: 3, cellPxW: nil, cellPxH: nil, padX: nil, padY: nil, pane: nil, right: nil)))
    }
}
