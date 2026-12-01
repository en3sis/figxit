import XCTest
@testable import figxit_helper

final class HelperLockTests: XCTestCase {
    private func folder() throws -> String {
        let path = "/tmp/fx-" + UUID().uuidString.prefix(8)
        try FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true)
        addTeardownBlock {
            chmod(path, 0o700)
            try? FileManager.default.removeItem(atPath: path)
        }
        return path
    }

    func testTwoHelpersStartedTogetherLeaveExactlyOneListening() throws {
        for _ in 0..<20 {
            let path = try folder() + "/state/h.sock"
            let servers = [SocketServer(path: path) { _, _ in nil }, SocketServer(path: path) { _, _ in nil }]
            let ready = DispatchSemaphore(value: 0)
            let go = DispatchSemaphore(value: 0)
            let done = DispatchGroup()
            let lock = NSLock()
            var results: [SocketServer.Start] = []
            for server in servers {
                done.enter()
                Thread.detachNewThread {
                    ready.signal()
                    go.wait()
                    let result: SocketServer.Start = server.start()
                    lock.lock()
                    results.append(result)
                    lock.unlock()
                    done.leave()
                }
            }
            ready.wait()
            ready.wait()
            go.signal()
            go.signal()
            done.wait()
            XCTAssertEqual(results.filter { $0 == .listening }.count, 1, "\(results)")
            XCTAssertEqual(results.filter { $0 == .running }.count, 1, "\(results)")
            XCTAssertTrue(SocketServer(path: path) { _, _ in nil }.alreadyRunning())
        }
    }

    func testASocketPathOf104BytesOrMoreReturnsItsLength() throws {
        let base = try folder() + "/"
        let path = base + String(repeating: "x", count: 110 - base.utf8.count - 5) + ".sock"
        XCTAssertEqual(path.utf8.count, 110)
        let started: SocketServer.Start = SocketServer(path: path) { _, _ in nil }.start()
        XCTAssertEqual(started, .tooLong(110))
    }

    func testAFolderThatCannotBeCreatedReturnsItsError() throws {
        let parent = try folder()
        chmod(parent, 0o500)
        let started: SocketServer.Start = SocketServer(path: parent + "/state/h.sock") { _, _ in nil }.start()
        guard case .failed(let reason) = started else {
            return XCTFail("start did not fail: \(started)")
        }
        XCTAssertTrue(reason.contains(parent + "/state"), reason)
    }
}
