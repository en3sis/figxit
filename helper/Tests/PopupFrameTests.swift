import XCTest
@testable import figxit_helper

final class PopupFrameTests: XCTestCase {
    private let primary: CGFloat = 1117
    private let visible = NSRect(x: 0, y: 70, width: 1728, height: 1015)
    private let size = NSSize(width: 300, height: 66)

    func testGeometryMeasuresTheGapAboveAndBelowTheCursor() throws {
        let grid = try JSONDecoder().decode(Grid.self, from: Data(#"{"cols":80,"rows":24,"col":2,"row":1}"#.utf8))
        let terminal = Terminal(pid: 1, name: "Terminal", bundleId: nil)
        let placement = Placement(source: "ax", surface: Rect(.zero), cellW: 8, cellH: 20, x: 18, yTop: 100, yBelow: 120)
        for y in [28, 126] {
            let frame = CGRect(x: 18, y: y, width: 300, height: 66)
            let report = PopupGeometry(terminal: terminal, grid: grid, placement: placement, popup: frame)
            XCTAssertEqual(report.gap, 6)
            XCTAssertEqual(report.insetX, 2)
        }
    }

    private func frame(x: Double, yTop: Double, yBelow: Double) -> NSRect? {
        let placement = Placement(source: "cg", surface: Rect(.zero), cellW: 8, cellH: 17, x: x, yTop: yTop, yBelow: yBelow)
        return PopupController.frame(size: size, placement: placement, primary: primary, visible: visible)
    }

    private func grid(_ json: String) throws -> Grid {
        try JSONDecoder().decode(Grid.self, from: Data(json.utf8))
    }

    func testPopupSitsBelowTheCursorLine() {
        XCTAssertEqual(frame(x: 400, yTop: 500, yBelow: 517), NSRect(x: 400, y: 528, width: 300, height: 66))
    }

    func testPopupFlipsAboveTheLineWhenThereIsNoRoomBelow() {
        XCTAssertEqual(frame(x: 1600, yTop: 1020, yBelow: 1037), NSRect(x: 1428, y: 103, width: 300, height: 66))
    }

    private func fit(_ count: Int, selected: Int = 0, yTop: Double, lines: Int, fixed: Bool = false) -> Rows {
        let items = (0..<count).map { Item(label: "row\($0)", detail: nil, icon: nil, tint: nil, group: nil, hits: nil) }
        let rows = Rows(items: items, note: nil, selected: selected, first: 0, total: count, fixed: fixed)
        let placement = Placement(source: "cg", surface: Rect(.zero), cellW: 8, cellH: 17, x: 0, yTop: yTop, yBelow: yTop + 17)
        return PopupController.fit(rows, placement: placement, lines: lines, primary: primary, visible: visible, metrics: .regular)
    }

    func testTheListFillsUpToHalfTheTerminal() {
        XCTAssertEqual(fit(40, yTop: 100, lines: 50).items.count, 13)
        XCTAssertEqual(fit(40, yTop: 100, lines: 20).items.count, 8)
        XCTAssertEqual(fit(5, yTop: 100, lines: 50).items.count, 5)
    }

    func testTheListStaysBelowTheCursorWhileEightRowsFitThere() {
        XCTAssertEqual(fit(40, yTop: 700, lines: 80).items.count, 10)
        XCTAssertEqual(fit(40, yTop: 1000, lines: 80).items.count, 23)
    }

    func testAFixedHeightMayPassHalfTheTerminalButNotTheScreen() {
        XCTAssertEqual(fit(20, yTop: 100, lines: 30, fixed: true).items.count, 20)
        XCTAssertEqual(fit(50, yTop: 100, lines: 30, fixed: true).items.count, 31)
    }

    func testTheSelectedRowStaysWhenRowsAreCut() {
        let fitted = fit(20, selected: 19, yTop: 100, lines: 50)
        XCTAssertEqual(fitted.items.last?.label, "row19")
        XCTAssertEqual(fitted.first + fitted.items.count, 20)
        XCTAssertEqual(fitted.selected, fitted.items.count - 1)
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

    func testFullScreenTerminalWithTheDockOnTheLeftKeepsThePopupAtTheCursor() throws {
        let screen = NSRect(x: 0, y: 0, width: 1920, height: 1243)
        let dockOnTheLeft = NSRect(x: 84, y: 0, width: 1836, height: 1205)
        let placement = Placement(source: "ax", surface: Rect(CGRect(x: 0, y: 74, width: 1917, height: 1169)),
                                  cellW: 7.07, cellH: 16.22, x: 49.5, yTop: 1225.8, yBelow: 1242)
        let surface = CGRect(x: 0, y: 1243 - 74 - 1169, width: 1917, height: 1169)
        let bounds = Geometry.popupBounds(visible: dockOnTheLeft, screen: screen, surface: surface)
        let frame = try XCTUnwrap(PopupController.frame(size: size, placement: placement, primary: 1243, visible: bounds))
        XCTAssertEqual(frame.minX, 49.5)
        XCTAssertEqual(PopupController.frame(size: size, placement: placement, primary: 1243, visible: dockOnTheLeft)?.minX, 84)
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
        XCTAssertFalse(Grid.valid(Grid(cols: 80, rows: 24, col: 3, row: 3, cellPxW: 8, cellPxH: .nan, padX: 0, padY: 0, balance: nil, pane: true, right: nil)))
        XCTAssertFalse(Grid.valid(Grid(cols: 80, rows: 24, col: 3, row: 3, cellPxW: 8, cellPxH: 17, padX: .infinity, padY: 0, balance: nil, pane: true, right: nil)))
        XCTAssertTrue(Grid.valid(Grid(cols: 80, rows: 24, col: 3, row: 3, cellPxW: nil, cellPxH: nil, padX: nil, padY: nil, balance: nil, pane: nil, right: nil)))
    }
}
