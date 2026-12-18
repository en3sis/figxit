import XCTest
@testable import figxit_helper

private let observer = NSObject()

func distributedCalls(_ body: () -> Void) -> [String] {
    var calls: [String] = []
    let post: @convention(block) (AnyObject, NSString, AnyObject?, NSDictionary?, UInt) -> Void = { _, name, _, _, _ in calls.append("post \(name)") }
    let observe: @convention(block) (AnyObject, AnyObject, Selector, NSString?, AnyObject?, UInt) -> Void = { _, _, _, name, _, _ in calls.append("observe \(name ?? "")") }
    let block: @convention(block) (AnyObject, NSString?, AnyObject?, OperationQueue?, AnyObject) -> AnyObject = { _, name, _, _, _ in
        calls.append("observe \(name ?? "")")
        return observer
    }
    let replacements: [(String, Any)] = [
        ("postNotificationName:object:userInfo:options:", post),
        ("addObserver:selector:name:object:", observe),
        ("addObserver:selector:name:object:suspensionBehavior:", observe),
        ("addObserverForName:object:queue:usingBlock:", block),
    ]
    let methods = replacements.map { class_getInstanceMethod(DistributedNotificationCenter.self, NSSelectorFromString($0.0))! }
    let originals = zip(methods, replacements).map { method_setImplementation($0, imp_implementationWithBlock($1.1)) }
    defer { zip(methods, originals).forEach { method_setImplementation($0, $1) } }
    body()
    return calls
}

final class CaretTests: XCTestCase {
    private let screen = CGRect(x: 0, y: 0, width: 1512, height: 982)

    private func reply(id: Int = 1, bundle: String = "dev.zed.Zed", x: Double = 400, y: Double = 500, w: Double = 1, h: Double = 17) -> CaretReply {
        CaretReply(id: id, bundle: bundle, x: x, y: y, w: w, h: h)
    }

    private func client(screens: [CGRect]? = nil, _ requested: @escaping (Int) -> Void = { _ in }) -> CaretClient {
        let client = CaretClient(screens: { screens ?? [self.screen] })
        client.input = 3
        client.send = { line, fd in
            let request = try? JSONSerialization.jsonObject(with: line) as? [String: Any]
            XCTAssertEqual(fd, 3)
            XCTAssertEqual(request?.count, 2)
            XCTAssertEqual(request?["cmd"] as? String, "caret")
            if let id = request?["id"] as? Int { requested(id) }
        }
        return client
    }

    private func wait(_ done: () -> Bool) {
        let deadline = Date().addingTimeInterval(2)
        while !done(), Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
    }

    private func connect(_ path: String) -> Int32 {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        let connected = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        XCTAssertEqual(connected, 0)
        _ = fcntl(fd, F_SETFL, O_NONBLOCK)
        return fd
    }

    private func send(_ fd: Int32, _ line: String) {
        let bytes = Array((line + "\n").utf8)
        XCTAssertEqual(write(fd, bytes, bytes.count), bytes.count)
    }

    private func lines(_ fd: Int32, until count: Int) -> [String] {
        var received = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        wait {
            var read = Darwin.read(fd, &chunk, chunk.count)
            while read > 0 {
                received.append(contentsOf: chunk[0..<read])
                read = Darwin.read(fd, &chunk, chunk.count)
            }
            return received.filter { $0 == 0x0A }.count >= count
        }
        return received.split(separator: 0x0A).map { String(decoding: $0, as: UTF8.self) }
    }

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
        let client = client { posted.append($0) }
        client.ask { answers.append($0) }
        client.ask { answers.append($0) }
        XCTAssertEqual(posted, [1])
        client.received(reply(), from: 3)
        XCTAssertEqual(answers.count, 2)
        XCTAssertEqual(answers.first??.minX, 400)
        XCTAssertEqual(answers.first, answers.last)
    }

    func testAReplyFromZedOrHerdrIsTakenAndOneForAnotherRequestOrAppIsIgnored() {
        var answers: [CGRect?] = []
        let client = client()
        client.ask { answers.append($0) }
        client.received(reply(id: 2), from: 3)
        client.received(reply(id: 0), from: 3)
        client.received(reply(bundle: "com.apple.Safari"), from: 3)
        XCTAssertTrue(answers.isEmpty)
        client.received(reply(), from: 3)
        XCTAssertEqual(answers.count, 1)
        for (id, bundle) in [(2, "dev.zed.Zed-Preview"), (3, "dev.herdr.app")] {
            client.ask { answers.append($0) }
            client.received(reply(id: id, bundle: bundle), from: 3)
        }
        XCTAssertEqual(answers.count, 3)
    }

    func testAReplyForAnEarlierRequestIsIgnored() {
        var posted: [Int] = []
        var answers: [CGRect?] = []
        let client = client { posted.append($0) }
        client.ask { _ in }
        RunLoop.current.run(until: Date().addingTimeInterval(0.06))
        client.ask { answers.append($0) }
        XCTAssertEqual(posted, [1, 2])
        client.received(reply(id: 1), from: 3)
        XCTAssertTrue(answers.isEmpty)
        client.received(reply(id: 2), from: 3)
        XCTAssertEqual(answers.count, 1)
    }

    func testAReplyFromAConnectionOtherThanTheInputMethodsIsIgnored() {
        var answers: [CGRect?] = []
        let client = client()
        client.ask { answers.append($0) }
        client.received(reply(), from: 4)
        XCTAssertTrue(answers.isEmpty)
        client.received(reply(), from: 3)
        XCTAssertEqual(answers.count, 1)
    }

    func testOnceTheInputMethodsConnectionClosesNoRequestIsSentAndNoReplyIsTaken() {
        var posted: [Int] = []
        var answers: [CGRect?] = []
        let client = client { posted.append($0) }
        client.closed(4)
        XCTAssertEqual(client.input, 3)
        client.closed(3)
        XCTAssertNil(client.input)
        client.ask { answers.append($0) }
        client.received(reply(), from: 3)
        XCTAssertEqual(posted, [])
        XCTAssertTrue(answers.isEmpty)
    }

    func testARequestMadeBeforeTheInputMethodConnectsIsSentWhenItAnnouncesItself() {
        var posted: [Int] = []
        var answers: [CGRect?] = []
        let client = client { posted.append($0) }
        client.closed(3)
        client.ask { answers.append($0) }
        XCTAssertEqual(posted, [])
        client.input = 3
        XCTAssertEqual(posted, [1])
        client.received(reply(), from: 3)
        XCTAssertEqual(answers.count, 1)
        XCTAssertEqual(answers.first??.minX, 400)
        client.closed(3)
        client.input = 3
        XCTAssertEqual(posted, [1])
    }

    func testAReplyThatIsNotFiniteOrOffEveryScreenIsIgnored() {
        var answers: [CGRect?] = []
        let client = client(screens: [screen, CGRect(x: 1512, y: -200, width: 1920, height: 1080)])
        client.ask { answers.append($0) }
        client.received(reply(x: .nan), from: 3)
        client.received(reply(y: .infinity), from: 3)
        client.received(reply(w: -1), from: 3)
        client.received(reply(w: .nan), from: 3)
        client.received(reply(h: 0.5), from: 3)
        client.received(reply(h: 600), from: 3)
        client.received(reply(x: -5000), from: 3)
        client.received(reply(y: 1e12), from: 3)
        client.received(reply(x: 1_000_000_000_000), from: 3)
        XCTAssertTrue(answers.isEmpty)
        client.received(reply(x: 2000, y: 300, w: 0), from: 3)
        XCTAssertEqual(answers.count, 1)
        XCTAssertEqual(answers.first??.minX, 2000)
        XCTAssertEqual(answers.first??.minY, 665)
        XCTAssertEqual(answers.first??.width, 1)
        XCTAssertEqual(answers.first??.height, 17)
    }

    func testTheHelperTakesTheInputMethodAndItsCaretLinesFromItsSocket() {
        var answers: [CGRect?] = []
        let client = CaretClient(screens: { [self.screen] })
        let delegate = AppDelegate(caret: client)
        XCTAssertNil(delegate.handle(Data(#"{"cmd":"input"}"#.utf8), from: 5))
        XCTAssertEqual(client.input, 5)
        client.ask { answers.append($0) }
        XCTAssertNil(delegate.handle(Data(#"{"cmd":"caret","id":1,"bundle":"dev.zed.Zed","x":10,"y":500,"w":1,"h":17}"#.utf8), from: 6))
        XCTAssertTrue(answers.isEmpty)
        XCTAssertNil(delegate.handle(Data(#"{"cmd":"caret","id":1,"bundle":"dev.zed.Zed","x":400,"y":500,"w":1,"h":17}"#.utf8), from: 5))
        XCTAssertEqual(answers.count, 1)
        XCTAssertEqual(answers.first??.minX, 400)
        XCTAssertEqual(answers.first??.minY, 465)
    }

    func testARequestGoesOnlyToTheInputMethodsConnectionAndNoNotificationIsUsed() {
        var template = Array("/tmp/fx-XXXXXX".utf8CString)
        let folder = String(cString: mkdtemp(&template))
        defer { try? FileManager.default.removeItem(atPath: folder) }
        let path = folder + "/helper.sock"
        var answers: [CGRect?] = []
        var engineLines: [String] = []
        var otherLines: [String] = []
        XCTAssertEqual(distributedCalls { _ = CaretClient() }, [])
        let client = CaretClient(screens: { [self.screen] })
        let delegate = AppDelegate(caret: client)
        let calls = distributedCalls {
            let server = SocketServer(path: path, handler: { delegate.handle($0, from: $1) }, closed: { client.closed($0) })
            XCTAssertEqual(server.start(), .listening)
            client.send = server.send
            let engine = connect(path)
            let input = connect(path)
            send(input, #"{"cmd":"input"}"#)
            wait { client.input != nil }
            client.ask { answers.append($0) }
            XCTAssertEqual(lines(input, until: 1), [#"{"cmd":"caret","id":1}"#])
            send(engine, #"{"cmd":"caret","id":1,"bundle":"dev.zed.Zed","x":10,"y":500,"w":1,"h":17}"#)
            send(engine, #"{"cmd":"select","selected":0}"#)
            engineLines = lines(engine, until: 1)
            XCTAssertTrue(answers.isEmpty)
            send(input, #"{"cmd":"caret","id":1,"bundle":"dev.zed.Zed","x":400,"y":500,"w":1,"h":17}"#)
            wait { !answers.isEmpty }
            close(input)
            wait { client.input == nil }
            XCTAssertNil(client.input)
            let other = connect(path)
            send(other, #"{"cmd":"select","selected":0}"#)
            XCTAssertEqual(lines(other, until: 1).count, 1)
            client.ask { _ in }
            send(other, #"{"cmd":"select","selected":0}"#)
            otherLines = lines(other, until: 1)
            close(engine)
            close(other)
        }
        XCTAssertEqual(calls, [])
        XCTAssertEqual(answers.count, 1)
        XCTAssertEqual(answers.first??.minX, 400)
        XCTAssertEqual(engineLines.count, 1)
        XCTAssertTrue(engineLines.first?.contains("nothing shown") == true)
        XCTAssertEqual(otherLines.count, 1)
        XCTAssertTrue(otherLines.first?.contains("nothing shown") == true)
    }

    func testAnAskFiftyMillisecondsLaterPostsANewRequest() {
        var posted: [Int] = []
        let client = client { posted.append($0) }
        client.ask { _ in }
        RunLoop.current.run(until: Date().addingTimeInterval(0.06))
        client.ask { _ in }
        XCTAssertEqual(posted, [1, 2])
    }

    func testAnAskReplacedByANewerRequestGetsTheNewerCaret() {
        var first: [CGRect?] = []
        var second: [CGRect?] = []
        let client = client()
        client.ask { first.append($0) }
        RunLoop.current.run(until: Date().addingTimeInterval(0.06))
        client.ask { second.append($0) }
        client.received(reply(id: 1), from: 3)
        XCTAssertTrue(first.isEmpty)
        client.received(reply(id: 2, x: 700), from: 3)
        XCTAssertEqual(first.count, 1)
        XCTAssertEqual(first.first??.minX, 700)
        XCTAssertEqual(second.count, 1)
        XCTAssertEqual(second.first??.minX, 700)
    }

    func testAnAskReplacedByANewerRequestThatGetsNoReplyGetsNoCaret() {
        var answers: [String] = []
        let client = client()
        client.ask { answers.append("first \($0 == nil ? "none" : "caret")") }
        RunLoop.current.run(until: Date().addingTimeInterval(0.06))
        client.ask { answers.append("second \($0 == nil ? "none" : "caret")") }
        wait { answers.count == 2 }
        XCTAssertEqual(answers, ["first none", "second none"])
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
