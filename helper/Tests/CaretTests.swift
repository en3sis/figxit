import XCTest
@testable import figxit_helper

final class CaretTests: XCTestCase {
    func testPopupStartsAtTheWordBeforeZedsCursor() {
        let grid = try! JSONDecoder().decode(Grid.self, from: Data(#"{"cols":135,"rows":29,"col":2,"row":28,"cellPxW":7,"cellPxH":15,"pane":true}"#.utf8))
        let cursor = CGRect(x: 1304, y: 1098.4, width: 1, height: 15.6)
        let placement = Caret.placement(grid: grid, caret: 5, rect: cursor)
        XCTAssertEqual(placement.x, 1269, accuracy: 0.01)
        XCTAssertEqual(placement.yTop, 1098.4, accuracy: 0.01)
        XCTAssertEqual(placement.yBelow, 1114, accuracy: 0.01)
    }

    func testTwoAsksCloseTogetherPostOneRequestAndBothGetTheCaret() {
        var posted: [Int] = []
        var answers: [CGRect?] = []
        let client = CaretClient(post: { posted.append($0) })
        client.ask { answers.append($0) }
        client.ask { answers.append($0) }
        XCTAssertEqual(posted, [1])
        client.received(Notification(name: Caret.reply, object: nil, userInfo: ["id": 1, "bundle": "dev.zed.Zed", "x": 400.0, "y": 500.0, "w": 1.0, "h": 17.0]))
        XCTAssertEqual(answers.count, 2)
        XCTAssertEqual(answers.first??.minX, 400)
        XCTAssertEqual(answers.first, answers.last)
    }

    func testAnAskFiftyMillisecondsLaterPostsANewRequest() {
        var posted: [Int] = []
        let client = CaretClient(post: { posted.append($0) })
        client.ask { _ in }
        RunLoop.current.run(until: Date().addingTimeInterval(0.06))
        client.ask { _ in }
        XCTAssertEqual(posted, [1, 2])
    }

    func testAnInputMethodStartedAfterItsExecutableWasWrittenIsNotStale() throws {
        let executable = try XCTUnwrap(Bundle.main.executablePath)
        let link = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: executable)
        defer { try? FileManager.default.removeItem(atPath: link) }
        XCTAssertFalse(Caret.stale(pid: getpid(), executable: executable))
        XCTAssertFalse(Caret.stale(pid: getpid(), executable: link))
    }

    func testAnInputMethodStartedBeforeItsExecutableWasReplacedIsStale() throws {
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        try FileManager.default.copyItem(at: try XCTUnwrap(Bundle.main.executableURL).resolvingSymlinksInPath(), to: URL(fileURLWithPath: copy))
        defer { try? FileManager.default.removeItem(atPath: copy) }
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 0)], ofItemAtPath: copy)
        XCTAssertTrue(Caret.stale(pid: getpid(), executable: copy))
    }

    func testAnInputMethodThatCannotBeCheckedIsNotStale() throws {
        let executable = try XCTUnwrap(Bundle.main.executablePath)
        let exited = Process()
        exited.executableURL = URL(fileURLWithPath: "/usr/bin/true")
        try exited.run()
        exited.waitUntilExit()
        XCTAssertFalse(Caret.stale(pid: exited.processIdentifier, executable: executable))
        let missing = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        XCTAssertFalse(Caret.stale(pid: getpid(), executable: missing))
    }
}
