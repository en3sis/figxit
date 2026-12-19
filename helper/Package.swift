// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "figxit-helper",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(
            name: "figxit-helper",
            dependencies: ["figxit-caret"],
            path: "Sources/figxit-helper",
            linkerSettings: [
                .unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"]),
                .unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@loader_path"]),
            ]
        ),
        .executableTarget(
            name: "figxit-input",
            dependencies: ["figxit-caret"],
            path: "Sources/figxit-input"
        ),
        .target(
            name: "figxit-caret",
            path: "Sources/figxit-caret"
        ),
        .testTarget(
            name: "figxit-helperTests",
            dependencies: ["figxit-helper"],
            path: "Tests"
        ),
        .testTarget(
            name: "figxit-inputTests",
            dependencies: ["figxit-input"],
            path: "InputTests"
        ),
    ]
)
