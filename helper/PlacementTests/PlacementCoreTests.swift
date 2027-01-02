import PlacementCore
import XCTest

final class PlacementCoreTests: XCTestCase {
    private let grid = TerminalGrid(cols: 80, rows: 24, col: 3, row: 1, cellWidth: 10, cellHeight: 20, pane: true, right: false)
    private let surface = TerminalSurface(width: 820, height: 500, scale: 1, focused: false)

    func testCursorIsRelativeToTheSurface() {
        var policy = PlacementPolicy()
        policy.paddingX = 10
        policy.paddingY = 10
        let fit = figxitFit(grid, surface, policy)
        XCTAssertEqual(fit.status, CursorPlaced)
        XCTAssertEqual(fit.x, 40)
        XCTAssertEqual(fit.yTop, 30)
        XCTAssertEqual(fit.yBelow, 50)
    }

    func testSplitNeedsTheFocusedPane() {
        var window = surface
        window.width *= 2
        XCTAssertEqual(figxitFit(grid, window, PlacementPolicy()).status, CursorSplit)
        var pane = surface
        pane.focused = true
        XCTAssertEqual(figxitFit(grid, pane, PlacementPolicy()).status, CursorPlaced)
    }

    func testInvalidMeasurementsCannotProduceAPlacement() {
        var window = surface
        for scale in [0, -1, Double.nan, Double.infinity] {
            window.scale = scale
            XCTAssertEqual(figxitFit(grid, window, PlacementPolicy()).status, CursorUnavailable)
        }
        var policy = PlacementPolicy()
        policy.paddingX = surface.width / 2
        XCTAssertEqual(figxitFit(grid, surface, policy).status, CursorUnavailable)
        var invalid = grid
        invalid.cellHeight = .nan
        XCTAssertEqual(figxitFit(invalid, surface, PlacementPolicy()).status, CursorUnavailable)
    }
}
