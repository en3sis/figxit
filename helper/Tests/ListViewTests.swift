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
        let room = ListView.nameRoom(metrics)
        XCTAssertEqual(ListView.detailSpan(rows[0], column: column, room: room, metrics: metrics)?.start, column + metrics.detailGap)
        XCTAssertNil(ListView.detailSpan(rows[0], column: column, whole: true, room: room, metrics: metrics))
        XCTAssertNotNil(ListView.detailSpan(rows[1], column: column, room: room, metrics: metrics))
        XCTAssertLessThanOrEqual(ListView.size(for: rows, metrics: metrics).width, ListView.maxWidth)
    }

    func testDescriptionsStartInTheSamePlaceWhicheverRowsShow() {
        let columns = [["add", "apply"], ["cherry-pick", "clean"]].map { ListView.column(for: items($0), longest: "cherry-pick", metrics: metrics) }
        XCTAssertEqual(columns[0], columns[1])
        XCTAssertGreaterThan(columns[0], ListView.column(for: items(["add", "apply"]), metrics: metrics))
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
