import XCTest
@testable import figxit_helper

final class ListViewTests: XCTestCase {
    private let metrics = ListMetrics.regular

    private func items(_ labels: [String], detail: String? = nil) -> [Item] {
        labels.map { Item(label: $0, detail: detail, icon: nil, tint: nil, group: nil, hits: nil) }
    }

    func testALongNameStaysInsideTheList() {
        let rows = items([String(repeating: "long-branch-", count: 20), "main"], detail: "Remote branch")
        let column = ListView.column(for: rows, metrics: metrics)
        XCTAssertLessThanOrEqual(metrics.inset * 2 + metrics.labelOffset + column + 10, ListView.maxWidth)
        XCTAssertFalse(ListView.showsDetails(column: column, metrics: metrics))
        XCTAssertLessThanOrEqual(ListView.size(for: rows, metrics: metrics).width, ListView.maxWidth)
    }

    func testThePositionShowsOnlyWhenThereAreMoreRows() {
        let rows = items(["add", "apply"])
        let all = ListView.size(for: rows, total: 2, metrics: metrics).height
        XCTAssertGreaterThan(ListView.size(for: rows, total: 40, metrics: metrics).height, all)
    }

    func testSelectedTextIsDarkOnlyOnALightAccent() {
        XCTAssertTrue(ListView.needsDarkInk(IconStore.color(hex: "FFCC00")))
        XCTAssertFalse(ListView.needsDarkInk(IconStore.color(hex: "007AFF")))
        XCTAssertFalse(ListView.needsDarkInk(IconStore.color(hex: "F7821B")))
    }
}
