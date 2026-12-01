import XCTest
@testable import figxit_helper

final class SocketServerTests: XCTestCase {
    private static var servers: [SocketServer] = []
    private var folder = ""
    private var path: String { folder + "/helper.sock" }
    private var server: SocketServer!

    override func setUp() {
        folder = "/tmp/fx-" + UUID().uuidString.prefix(8)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(atPath: folder)
    }

    private func start(_ handler: @escaping (Data) -> Data?, closed: @escaping (Int32) -> Void = { _ in }) {
        server = SocketServer(path: path, handler: { line, _ in handler(line) }, closed: closed)
        XCTAssertEqual(server.start(), .listening)
        Self.servers.append(server)
    }

    private func connectClient() -> Int32 {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &addr.sun_path) { buffer in
            for (index, byte) in path.utf8.enumerated() { buffer[index] = byte }
        }
        let connected = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        XCTAssertEqual(connected, 0)
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        var timeout = timeval(tv_sec: 10, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        return fd
    }

    @discardableResult
    private func send(_ text: String, to fd: Int32) -> Bool {
        let bytes = Array(text.utf8)
        var sent = 0
        while sent < bytes.count {
            let count = bytes[sent...].withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
            guard count > 0 else { return false }
            sent += count
        }
        return true
    }

    private func readLine(_ fd: Int32) -> String? {
        var line: [UInt8] = []
        var byte: UInt8 = 0
        while read(fd, &byte, 1) == 1 {
            if byte == 0x0A { return String(decoding: line, as: UTF8.self) }
            line.append(byte)
        }
        return nil
    }

    private func readToEnd(_ fd: Int32) -> (bytes: Int, closed: Bool) {
        var chunk = [UInt8](repeating: 0, count: 65536)
        var total = 0
        while true {
            let count = read(fd, &chunk, chunk.count)
            if count == 0 { return (total, true) }
            if count < 0 { return (total, false) }
            total += count
        }
    }

    private func background(_ body: @escaping () -> Void) -> XCTestExpectation {
        let done = expectation(description: "client")
        Thread.detachNewThread {
            body()
            done.fulfill()
        }
        return done
    }

    func testAClientThatStopsReadingDoesNotHoldUpAnotherClientsReply() {
        let reply = Data(repeating: 0x61, count: 1024)
        start { _ in reply }
        let slow = connectClient()
        send(String(repeating: "{\"cmd\":\"select\"}\n", count: 100), to: slow)
        let release = DispatchSemaphore(value: 0)
        var slowEnd = (bytes: 0, closed: false)
        let drained = background {
            _ = release.wait(timeout: .now() + 3)
            var timeout = timeval(tv_sec: 2, tv_usec: 0)
            setsockopt(slow, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
            slowEnd = self.readToEnd(slow)
            close(slow)
        }
        var delay: TimeInterval = .infinity
        let measured = background {
            var ready = pollfd(fd: slow, events: Int16(POLLIN), revents: 0)
            poll(&ready, 1, 10000)
            let other = self.connectClient()
            let start = Date()
            self.send("{\"cmd\":\"select\"}\n", to: other)
            if self.readLine(other) != nil { delay = Date().timeIntervalSince(start) }
            close(other)
            release.signal()
        }
        wait(for: [measured, drained], timeout: 30)
        XCTAssertLessThan(delay, 0.5)
        XCTAssertTrue(slowEnd.closed)
        XCTAssertLessThan(slowEnd.bytes, 100 * 1025)
    }

    func testBroadcastsDoNotWaitForAClientThatNeverReads() {
        start { _ in Data(#"{"ok":true}"#.utf8) }
        let idle = connectClient()
        let reader = connectClient()
        let accepted = background {
            for fd in [idle, reader] {
                self.send("{\"cmd\":\"select\"}\n", to: fd)
                XCTAssertNotNil(self.readLine(fd))
            }
        }
        wait(for: [accepted], timeout: 10)
        var lines = 0
        let received = background {
            while let line = self.readLine(reader), line != "end" { lines += 1 }
        }
        let release = DispatchSemaphore(value: 0)
        let released = background {
            _ = release.wait(timeout: .now() + 3)
            close(idle)
        }
        let start = Date()
        for _ in 0..<2000 { server.broadcast(Data(#"{"event":"hidden"}"#.utf8)) }
        server.broadcast(Data("end".utf8))
        let elapsed = Date().timeIntervalSince(start)
        release.signal()
        wait(for: [received, released], timeout: 20)
        close(reader)
        XCTAssertLessThan(elapsed, 0.5)
        XCTAssertEqual(lines, 2000)
    }

    func testALineOverOneMebibyteClosesTheConnection() {
        var handled = 0
        start { _ in
            handled += 1
            return nil
        }
        var end = (bytes: 0, closed: false)
        var elapsed: TimeInterval = .infinity
        let done = background {
            let fd = self.connectClient()
            let start = Date()
            self.send(String(repeating: "a", count: 4 << 20), to: fd)
            end = self.readToEnd(fd)
            elapsed = Date().timeIntervalSince(start)
            close(fd)
        }
        wait(for: [done], timeout: 60)
        XCTAssertTrue(end.closed)
        XCTAssertLessThan(elapsed, 2)
        XCTAssertEqual(handled, 0)
    }

    func testAClientDroppedForALongLineIsReportedClosed() {
        var dropped = 0
        start({ _ in nil }, closed: { _ in dropped += 1 })
        let done = background {
            let fd = self.connectClient()
            self.send(String(repeating: "a", count: 4 << 20), to: fd)
            _ = self.readToEnd(fd)
            close(fd)
        }
        wait(for: [done], timeout: 60)
        XCTAssertEqual(dropped, 1)
    }

    func testLinesSplitAcrossWritesAndLongLinesUnderTheLimitGetTheirReplies() {
        var lengths: [Int] = []
        start { line in
            lengths.append(line.count)
            return Data("\(line.count)".utf8)
        }
        var replies: [String] = []
        let done = background {
            let fd = self.connectClient()
            self.send("ab", to: fd)
            self.send("c\n\nde\nf", to: fd)
            for _ in 0..<9 { self.send(String(repeating: "g", count: 100_000), to: fd) }
            self.send("\n", to: fd)
            for _ in 0..<3 { replies.append(self.readLine(fd) ?? "none") }
            close(fd)
        }
        wait(for: [done], timeout: 30)
        XCTAssertEqual(replies, ["3", "2", "900001"])
        XCTAssertEqual(lengths, [3, 2, 900_001])
    }
}
