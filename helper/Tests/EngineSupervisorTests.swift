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
        [ -f deaf ] && trap '' TERM
        echo $$ >> started
        echo "$FIGXIT_PARENT" > parent
        ls /dev/fd > fds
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

    private func crash() {
        kill(running()[0], SIGKILL)
        XCTAssertTrue(wait { running().isEmpty })
        wait(0.1) { false }
    }

    private func assertOneEngineThatStopEnds(_ supervisor: EngineSupervisor, file: StaticString = #filePath, line: UInt = #line) {
        wait(2) { false }
        XCTAssertEqual(running().count, 1, "engines running: \(running())", file: file, line: line)
        supervisor.stop()
        XCTAssertTrue(wait { running().isEmpty }, "engines still running after stop(): \(running())", file: file, line: line)
    }

    func testRestartDuringTheBackoffLeavesOneTrackedEngine() throws {
        let supervisor = try supervisor()
        crash()
        supervisor.restart()
        assertOneEngineThatStopEnds(supervisor)
    }

    func testPauseAndResumeDuringTheBackoffLeaveOneTrackedEngine() throws {
        let supervisor = try supervisor()
        crash()
        supervisor.stop()
        supervisor.resume()
        assertOneEngineThatStopEnds(supervisor)
    }

    func testPauseDuringTheBackoffKeepsTheEngineStopped() throws {
        let supervisor = try supervisor()
        crash()
        supervisor.stop()
        wait(2) { false }
        XCTAssertEqual(running(), [])
    }

    func testPauseAndResumeInARowLeaveOneTrackedEngine() throws {
        let supervisor = try supervisor()
        supervisor.stop()
        supervisor.resume()
        assertOneEngineThatStopEnds(supervisor)
    }

    func testTwoQuickRestartsLeaveOneTrackedEngine() throws {
        let supervisor = try supervisor()
        supervisor.restart()
        wait(0.25) { false }
        supervisor.restart()
        assertOneEngineThatStopEnds(supervisor)
    }

    func testAnEngineLeftByACrashedHelperIsReplacedOnceItExits() throws {
        let orphan = Process()
        orphan.executableURL = engine
        orphan.environment = ["PATH": "/usr/bin:/bin", "STUB_LIFE": "1"]
        try orphan.run()
        XCTAssertTrue(wait { running().count == 1 })
        let supervisor = try XCTUnwrap(EngineSupervisor(url: engine))
        supervisor.start()
        XCTAssertTrue(wait { running().count == 1 && !running().contains(orphan.processIdentifier) })
        assertOneEngineThatStopEnds(supervisor)
    }

    func testStopAndRestartEndAnEngineThatIgnoresSIGTERM() throws {
        FileManager.default.createFile(atPath: dir.appendingPathComponent("deaf").path, contents: nil)
        let supervisor = try supervisor()
        let first = running()
        supervisor.restart()
        XCTAssertTrue(wait { running().count == 1 && running() != first }, "engines running: \(running())")
        assertOneEngineThatStopEnds(supervisor)
    }

    func testQuitEndsAnEngineThatIgnoresSIGTERMBeforeItReturns() throws {
        FileManager.default.createFile(atPath: dir.appendingPathComponent("deaf").path, contents: nil)
        let supervisor = try supervisor()
        let started = Date()
        supervisor.quit()
        XCTAssertLessThan(Date().timeIntervalSince(started), 1.5)
        XCTAssertTrue(wait(0.3) { running().isEmpty }, "engines still running after quit(): \(running())")
    }

    func testAnEngineThatFindsAnotherOneServingLeavesThePopupAlone() throws {
        let other = Process()
        other.executableURL = engine
        other.environment = ["PATH": "/usr/bin:/bin"]
        try other.run()
        XCTAssertTrue(wait { FileManager.default.fileExists(atPath: dir.appendingPathComponent("serving").path) })
        let supervisor = try XCTUnwrap(EngineSupervisor(url: engine))
        var stops = 0
        supervisor.onStop = { stops += 1 }
        supervisor.start()
        XCTAssertTrue(wait { started().count == 3 })
        wait(0.3) { false }
        XCTAssertEqual(stops, 0)
        XCTAssertEqual(running(), [other.processIdentifier])
        supervisor.stop()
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

    func testOnChangeRunsWhenTheEngineStartsAndExits() throws {
        let supervisor = try XCTUnwrap(EngineSupervisor(url: engine))
        var states: [Bool] = []
        supervisor.onChange = { [unowned supervisor] in states.append(supervisor.running) }
        supervisor.start()
        XCTAssertTrue(wait { running().count == 1 })
        XCTAssertEqual(states, [true])
        kill(running()[0], SIGKILL)
        XCTAssertTrue(wait { states.count == 3 }, "states: \(states)")
        XCTAssertEqual(states, [true, false, true])
        supervisor.stop()
        XCTAssertTrue(wait { states.count == 4 }, "states: \(states)")
        XCTAssertEqual(states, [true, false, true, false])
    }

    func testTheEngineGetsTheHelperPidDefaultSignalsAndOnlyStandardFiles() throws {
        let previous = signal(SIGTERM, SIG_IGN)
        defer { signal(SIGTERM, previous) }
        let file = open("/dev/null", O_RDONLY)
        let high = fcntl(file, F_DUPFD, 200)
        defer {
            close(high)
            close(file)
        }
        let supervisor = try supervisor()
        XCTAssertTrue(wait { FileManager.default.fileExists(atPath: dir.appendingPathComponent("serving").path) })
        let parent = try String(contentsOf: dir.appendingPathComponent("parent"), encoding: .utf8)
        XCTAssertEqual(parent, "\(getpid())\n")
        let fds = try String(contentsOf: dir.appendingPathComponent("fds"), encoding: .utf8).split(separator: "\n")
        XCTAssertFalse(fds.contains(Substring(String(high))), "inherited: \(fds)")
        supervisor.stop()
        XCTAssertTrue(wait { running().isEmpty })
    }
}
