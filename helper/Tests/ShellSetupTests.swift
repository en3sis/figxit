import AppKit
import XCTest
@testable import figxit_helper

final class ShellSetupTests: XCTestCase {
    func testAppendKeepsASymlinkAndWritesTheLinkedFile() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let real = dir.appendingPathComponent("dotfiles-zshrc").path
        let link = dir.appendingPathComponent(".zshrc").path
        try "orig\n".write(toFile: real, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: real)

        try SetupWindow.append("added\n", to: link)

        XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: link), real)
        XCTAssertEqual(try String(contentsOfFile: real, encoding: .utf8), "orig\nadded\n")
    }

    private func inTemporaryHome(_ body: (String) throws -> Void) throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        try FileManager.default.createDirectory(atPath: home, withIntermediateDirectories: true)
        let saved = ["CFFIXED_USER_HOME", "ZDOTDIR", "XDG_CONFIG_HOME"].map { ($0, ProcessInfo.processInfo.environment[$0]) }
        setenv("CFFIXED_USER_HOME", home, 1)
        unsetenv("ZDOTDIR")
        unsetenv("XDG_CONFIG_HOME")
        defer {
            for (name, value) in saved {
                if let value = value { setenv(name, value, 1) } else { unsetenv(name) }
            }
            try? FileManager.default.removeItem(atPath: home)
        }
        guard NSHomeDirectory() == home else { return XCTFail("NSHomeDirectory() ignores CFFIXED_USER_HOME") }
        try body(home)
    }

    private func click(_ action: String, _ shell: Shell) -> String {
        let window = SetupWindow()
        guard window.responds(to: NSSelectorFromString(action)) else {
            XCTFail("SetupWindow has no \(action)")
            return ""
        }
        let button = NSButton()
        button.tag = Shell.allCases.firstIndex(of: shell) ?? 0
        _ = window.perform(NSSelectorFromString(action), with: button)
        return Mirror(reflecting: window).children.first { $0.label == "status" }.flatMap { ($0.value as? NSTextField)?.stringValue } ?? ""
    }

    private func write(_ path: String, _ bytes: [UInt8]) {
        try? FileManager.default.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: path, contents: Data(bytes))
    }

    private func bytes(_ path: String) -> [UInt8] {
        [UInt8](FileManager.default.contents(atPath: path) ?? Data())
    }

    func testSetUpKeepsTheLastLineOfANonUTF8RcFile() throws {
        try inTemporaryHome { home in
            let original = Array("# Caf".utf8) + [0xE9] + Array("\nsource ~/x.zsh".utf8)
            write(home + "/.zshrc", original)

            _ = click("addLine:", .zsh)

            XCTAssertEqual(bytes(home + "/.zshrc"), original + Array("\n\n# Figxit\n\(Shell.zsh.line)\n".utf8))
        }
    }

    func testSetUpSeesTheLineInANonUTF8RcFile() throws {
        try inTemporaryHome { home in
            let original = Array("# M".utf8) + [0xFC] + Array("ller\neval \"$(figxit init zsh)\"\n".utf8)
            write(home + "/.zshrc", original)

            XCTAssertNotNil(Shell.zsh.loadedFrom)
            _ = click("addLine:", .zsh)

            XCTAssertEqual(bytes(home + "/.zshrc"), original)
        }
    }

    func testSetUpForBashWritesTheBashrcThatANonUTF8BashProfileSources() throws {
        try inTemporaryHome { home in
            let profile = Array("# J".utf8) + [0xE9] + Array("r".utf8) + [0xF4] + Array("me\n. ~/.bashrc\n".utf8)
            write(home + "/.bash_profile", profile)
            write(home + "/.bashrc", Array("alias g=git\n".utf8))

            _ = click("addLine:", .bash)

            XCTAssertEqual(bytes(home + "/.bash_profile"), profile)
            XCTAssertEqual(bytes(home + "/.bashrc"), Array("alias g=git\n\n# Figxit\n\(Shell.bash.line)\n".utf8))
        }
    }

    func testSetUpLeavesAnRcFileItCannotReadAlone() throws {
        try inTemporaryHome { home in
            let rc = home + "/.zshrc"
            write(rc, Array("export KEEP=1".utf8))
            chmod(rc, 0o200)

            let status = click("addLine:", .zsh)
            chmod(rc, 0o600)

            XCTAssertEqual(bytes(rc), Array("export KEEP=1".utf8))
            XCTAssertTrue(status.hasPrefix("Could not"), status)
        }
    }

    func testSetUpWritesTheZshrcInZDOTDIR() throws {
        try inTemporaryHome { home in
            write(home + "/.zshenv", Array("export ZDOTDIR=\"$HOME/.config/zsh\"\n".utf8))
            write(home + "/.config/zsh/.zshrc", Array("alias g=git\n".utf8))

            _ = click("addLine:", .zsh)

            XCTAssertFalse(FileManager.default.fileExists(atPath: home + "/.zshrc"))
            XCTAssertEqual(bytes(home + "/.config/zsh/.zshrc"), Array("alias g=git\n\n# Figxit\n\(Shell.zsh.line)\n".utf8))
            XCTAssertNotNil(Shell.zsh.loadedFrom)
        }
    }

    func testTheZshFolderCheckDoesNotWaitForABackgroundJob() throws {
        try inTemporaryHome { home in
            write(home + "/.zshenv", Array("export ZDOTDIR=\"$HOME/z\"\nsleep 5 &\n".utf8))
            let start = Date()

            XCTAssertEqual(Shell.zdotdir(zsh: "/bin/zsh", home: home, environment: ["PATH": "/usr/bin:/bin"]), home + "/z")
            XCTAssertLessThan(Date().timeIntervalSince(start), 2)
        }
    }

    func testTheZshFolderCheckGivesUpAfterTwoSeconds() throws {
        try inTemporaryHome { home in
            write(home + "/.zshenv", Array("trap '' TERM\nexport ZDOTDIR=\"$HOME/z\"\nsleep 6\n".utf8))
            let start = Date()

            XCTAssertEqual(Shell.zdotdir(zsh: "/bin/zsh", home: home, environment: ["PATH": "/usr/bin:/bin"]), home)
            XCTAssertLessThan(Date().timeIntervalSince(start), 3)
        }
    }

    func testSetUpForFishWritesIntoXDGConfigHome() throws {
        try inTemporaryHome { home in
            setenv("XDG_CONFIG_HOME", home + "/xdg", 1)

            _ = click("addLine:", .fish)

            XCTAssertEqual(bytes(home + "/xdg/fish/conf.d/figxit.fish"), Array("# Figxit\n\(Shell.fish.line)\n".utf8))
            XCTAssertFalse(FileManager.default.fileExists(atPath: home + "/.config/fish"))
        }
    }

    func testACommentThatMentionsFigxitIsNotSetUp() throws {
        try inTemporaryHome { home in
            write(home + "/.zshrc", Array("# removed figxit, it was too slow\n".utf8))

            XCTAssertNil(Shell.zsh.loadedFrom)
        }
    }

    func testALineToAMissingFigxitIsNotReady() throws {
        try inTemporaryHome { home in
            write(home + "/.zshrc", Array("eval \"$('\(home)/gone/Figxit.app/Contents/MacOS/figxit-engine' init zsh)\"\n".utf8))

            XCTAssertFalse(Checks.ready)
        }
    }

    func testFixSaysWhenItCannotFindTheOldPath() throws {
        try inTemporaryHome { home in
            let line = Array("eval \"$('/Users/Caf".utf8) + [0xE9] + Array("/Figxit.app/Contents/MacOS/figxit-engine' init zsh)\"\n".utf8)
            write(home + "/.zshrc", line)

            let status = click("fixLine:", .zsh)

            XCTAssertEqual(bytes(home + "/.zshrc"), line)
            XCTAssertEqual(status, "Could not find the old path in ~/.zshrc. Edit it by hand.")
        }
    }

    func testFixPointsTheLineToThisCopyThroughASymlink() throws {
        try inTemporaryHome { home in
            let real = home + "/dotfiles/zshrc"
            let latin1 = Array("# Caf".utf8) + [0xE9] + Array("\n".utf8)
            write(real, latin1 + Array("eval \"$('/Volumes/Figxit/Figxit.app/Contents/MacOS/figxit-engine' init zsh)\"\n".utf8))
            try FileManager.default.createSymbolicLink(atPath: home + "/.zshrc", withDestinationPath: real)

            _ = click("fixLine:", .zsh)

            XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: home + "/.zshrc"), real)
            XCTAssertEqual(bytes(real), latin1 + Array("\(Shell.zsh.line)\n".utf8))
        }
    }

    func testFixRewritesOnlyThePathThatRunsInit() throws {
        try inTemporaryHome { home in
            write(home + "/.zshrc", Array("# eval \"$(/opt/gone/figxit init zsh)\"\nsource /opt/gone/figxit-extras.zsh\nalias fx=/opt/gone/figxit; eval \"$(/opt/gone/figxit init zsh)\"\nalias fy=/opt/gone/figxit\n".utf8))

            _ = click("fixLine:", .zsh)

            XCTAssertEqual(String(decoding: bytes(home + "/.zshrc"), as: UTF8.self), "# eval \"$(/opt/gone/figxit init zsh)\"\nsource /opt/gone/figxit-extras.zsh\nalias fx=/opt/gone/figxit; \(Shell.zsh.line)\nalias fy=/opt/gone/figxit\n")
        }
    }

    func testTheLineRunsTheEngineFromAFolderWithQuotesAndDollarSigns() throws {
        let work = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        let dir = work + "/Jo's \"Apps\" $(touch ran) `touch ran` \\' Apps"
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(atPath: work) }
        let engine = dir + "/figxit-engine"
        FileManager.default.createFile(atPath: engine, contents: Data("#!/bin/sh\necho \"echo engine-$2\"\n".utf8), attributes: [.posixPermissions: 0o755])
        var runs: [(Shell, String, [String])] = [(.zsh, "/bin/zsh", ["-f", "-c"]), (.bash, "/bin/bash", ["--norc", "--noprofile", "-c"])]
        if let fish = Checks.find("fish") { runs.append((.fish, fish, ["--no-config", "--interactive", "-c"])) }

        for (shell, path, arguments) in runs {
            let process = Process()
            let pipe = Pipe()
            process.executableURL = URL(fileURLWithPath: path)
            process.arguments = arguments + [shell.line(engine: engine)]
            process.currentDirectoryURL = URL(fileURLWithPath: work)
            process.environment = ["HOME": work, "PATH": "/usr/bin:/bin", "TERM": "dumb"]
            process.standardInput = FileHandle.nullDevice
            process.standardOutput = pipe
            process.standardError = FileHandle.nullDevice
            try process.run()
            let output = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            process.waitUntilExit()

            XCTAssertEqual(output, "engine-\(shell.rawValue)\n", shell.rawValue)
            XCTAssertEqual(Shell.unquoted(Shell.setupCommand(in: shell.line(engine: engine), for: shell) ?? "", for: shell), engine, shell.rawValue)
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: work + "/ran"))
    }

    func testSetupCommandFindsOnlyAFigxitLineThatRuns() {
        XCTAssertEqual(Shell.setupCommand(in: "alias g=git\neval \"$(figxit init zsh)\"\n", for: .zsh), "figxit")
        XCTAssertEqual(Shell.setupCommand(in: "status is-interactive; and '/Applications/Figxit.app/Contents/MacOS/figxit-engine' init fish | source", for: .fish), "'/Applications/Figxit.app/Contents/MacOS/figxit-engine'")
        XCTAssertNil(Shell.setupCommand(in: "eval \"$(starship init zsh)\"", for: .zsh))
        XCTAssertNil(Shell.setupCommand(in: "  # eval \"$(figxit init zsh)\"", for: .zsh))
        XCTAssertNil(Shell.setupCommand(in: "eval \"$(figxit init bash)\"", for: .zsh))
    }

    func testOnlyACopyOutsideADiskImageOrTranslocationWritesTheLine() {
        XCTAssertTrue(Install.needsMove("/Volumes/Figxit/Figxit.app/Contents/MacOS/figxit-engine", readOnly: false))
        XCTAssertTrue(Install.needsMove("/private/var/folders/x/T/AppTranslocation/0A1B/d/Figxit.app/Contents/MacOS/figxit-engine", readOnly: false))
        XCTAssertTrue(Install.needsMove("/Applications/Figxit.app/Contents/MacOS/figxit-engine", readOnly: true))
        XCTAssertFalse(Install.needsMove("/Applications/Figxit.app/Contents/MacOS/figxit-engine", readOnly: false))
        XCTAssertFalse(Install.needsMove(NSHomeDirectory() + "/Applications/Figxit.app/Contents/MacOS/figxit-engine", readOnly: false))
    }
}
