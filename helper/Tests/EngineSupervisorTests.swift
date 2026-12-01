import XCTest
@testable import figxit_helper

final class EngineSupervisorTests: XCTestCase {
    private var dir: URL!
    private var engine: URL { dir.appendingPathComponent("figxit-engine") }

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let stub = """
        #!/bin/sh
        cd "$(dirname "$0")" || exit 1
        echo $$ >> started
        [ -f serving ] && kill -0 "$(cat serving)" 2>/dev/null && exit 3
        echo $$ > serving
        exec sleep "${STUB_LIFE:-600}"

        """
        try stub.write(to: engine, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: engine.path)
    }

    override func tearDownWithError() throws {
        for pid in started() { kill(pid, SIGKILL) }
        try? FileManager.default.removeItem(at: dir)
    }

    private func started() -> [pid_t] {
        let text = (try? String(contentsOf: dir.appendingPathComponent("started"), encoding: .utf8)) ?? ""
        return text.split(separator: "\n").compactMap { pid_t($0) }
    }

    private func running() -> [pid_t] {
        started().filter { kill($0, 0) == 0 }
    }

    @discardableResult
    private func wait(_ seconds: TimeInterval = 8, until done: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while !done(), Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
        return done()
    }

    private func supervisor() throws -> EngineSupervisor {
        let supervisor = try XCTUnwrap(EngineSupervisor(url: engine))
        supervisor.start()
        XCTAssertTrue(wait { running().count == 1 })
        return supervisor
    }

    func testOnStopRunsOnPauseAndWhenTheEngineExits() throws {
        let supervisor = try supervisor()
        var stops = 0
        supervisor.onStop = { stops += 1 }
        kill(running()[0], SIGKILL)
        XCTAssertTrue(wait { stops == 1 })
        XCTAssertTrue(wait { running().count == 1 })
        supervisor.stop()
        XCTAssertEqual(stops, 2)
        XCTAssertTrue(wait { running().isEmpty })
        XCTAssertEqual(stops, 2)
    }
}
