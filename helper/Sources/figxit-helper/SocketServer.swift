import Foundation

final class SocketServer {
    static let lineLimit = 1 << 20
    static let queueLimit = 1 << 16
    private let path: String
    private let handler: (Data, Int32) -> Data?
    private let closed: (Int32) -> Void
    private var listenFd: Int32 = -1
    private var lockFd: Int32 = -1
    private var acceptSource: DispatchSourceRead?
    private var clients: [Int32: Client] = [:]

    private struct Client {
        let reader: DispatchSourceRead
        let sources: DispatchGroup
        var writer: DispatchSourceWrite?
        var input = Data()
        var output = Data()
    }

    init(path: String, handler: @escaping (Data, Int32) -> Data?, closed: @escaping (Int32) -> Void = { _ in }) {
        self.path = path
        self.handler = handler
        self.closed = closed
    }

    private func address() -> sockaddr_un? {
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        let capacity = MemoryLayout.size(ofValue: addr.sun_path)
        guard bytes.count < capacity else { return nil }
        withUnsafeMutableBytes(of: &addr.sun_path) { buffer in
            for (index, byte) in bytes.enumerated() { buffer[index] = byte }
        }
        return addr
    }

    private func withAddress(_ body: (UnsafePointer<sockaddr>, socklen_t) -> Int32) -> Int32 {
        guard var addr = address() else { return -1 }
        return withUnsafePointer(to: &addr) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                body($0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
    }

    func alreadyRunning() -> Bool {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        return withAddress { connect(fd, $0, $1) } == 0
    }

    enum Start: Equatable {
        case listening
        case running
        case tooLong(Int)
        case failed(String)
    }

    func start() -> Start {
        signal(SIGPIPE, SIG_IGN)
        let folder = (path as NSString).deletingLastPathComponent
        do {
            try FileManager.default.createDirectory(
                atPath: folder,
                withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
        } catch {
            return .failed("Figxit could not create \(folder). \(error.localizedDescription)")
        }
        chmod(folder, 0o700)
        lockFd = open((path as NSString).deletingPathExtension + ".lock", O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
        guard lockFd >= 0 else { return .failed("Figxit could not write to \(folder): \(String(cString: strerror(errno))).") }
        if flock(lockFd, LOCK_EX | LOCK_NB) != 0, errno == EWOULDBLOCK { return .running }
        if alreadyRunning() { return .running }
        guard address() != nil else { return .tooLong(path.utf8.count) }
        unlink(path)
        listenFd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard listenFd >= 0, withAddress({ bind(listenFd, $0, $1) }) == 0, listen(listenFd, 8) == 0 else {
            return .failed("Figxit could not listen on \(path): \(String(cString: strerror(errno))).")
        }
        chmod(path, 0o600)
        let source = DispatchSource.makeReadSource(fileDescriptor: listenFd, queue: .main)
        source.setEventHandler { [weak self] in self?.acceptClient() }
        source.resume()
        acceptSource = source
        return .listening
    }

    func broadcast(_ message: Data) {
        for fd in clients.keys { send(message, to: fd) }
    }

    private func acceptClient() {
        let fd = accept(listenFd, nil, nil)
        guard fd >= 0 else { return }
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
        let sources = DispatchGroup()
        sources.enter()
        let reader = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
        reader.setEventHandler { [weak self] in self?.readClient(fd) }
        reader.setCancelHandler { sources.leave() }
        clients[fd] = Client(reader: reader, sources: sources)
        reader.resume()
    }

    private func drop(_ fd: Int32) {
        guard let client = clients.removeValue(forKey: fd) else { return }
        client.writer?.cancel()
        client.reader.cancel()
        client.sources.notify(queue: .main) { close(fd) }
        closed(fd)
    }

    private func readClient(_ fd: Int32) {
        var chunk = [UInt8](repeating: 0, count: 65536)
        let count = read(fd, &chunk, chunk.count)
        if count < 0, errno == EAGAIN || errno == EINTR { return }
        guard count > 0, clients[fd] != nil else { return drop(fd) }
        let received = chunk[..<count]
        guard let last = received.lastIndex(of: 0x0A) else {
            clients[fd]!.input.append(contentsOf: received)
            if clients[fd]!.input.count > Self.lineLimit { drop(fd) }
            return
        }
        var lines = clients[fd]!.input
        clients[fd]!.input = Data(received[(last + 1)...])
        lines.append(contentsOf: received[..<last])
        for line in lines.split(separator: 0x0A) {
            guard clients[fd] != nil else { return }
            guard line.count <= Self.lineLimit else { return drop(fd) }
            guard let reply = handler(Data(line), fd) else { continue }
            send(reply, to: fd)
        }
    }

    func send(_ message: Data, to fd: Int32) {
        guard clients[fd] != nil else { return }
        clients[fd]!.output.append(message)
        clients[fd]!.output.append(0x0A)
        flush(fd)
    }

    private func flush(_ fd: Int32) {
        guard let output = clients[fd]?.output else { return }
        var sent = 0
        while sent < output.count {
            let count = output.withUnsafeBytes { write(fd, $0.baseAddress! + sent, $0.count - sent) }
            if count > 0 {
                sent += count
            } else if count < 0, errno == EAGAIN {
                break
            } else if count < 0, errno == EINTR {
                continue
            } else {
                return drop(fd)
            }
        }
        guard output.count - sent <= Self.queueLimit else { return drop(fd) }
        clients[fd]!.output = Data(output.dropFirst(sent))
        if sent == output.count {
            clients[fd]!.writer?.cancel()
            clients[fd]!.writer = nil
        } else if clients[fd]!.writer == nil {
            let sources = clients[fd]!.sources
            sources.enter()
            let writer = DispatchSource.makeWriteSource(fileDescriptor: fd, queue: .main)
            writer.setEventHandler { [weak self] in self?.flush(fd) }
            writer.setCancelHandler { sources.leave() }
            clients[fd]!.writer = writer
            writer.resume()
        }
    }
}
