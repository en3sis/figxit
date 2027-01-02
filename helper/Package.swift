// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "figxit-helper",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "PlacementCore"),
        .executableTarget(
            name: "figxit-helper",
            dependencies: ["figxit-caret", "PlacementCore"],
            path: "Sources/figxit-helper"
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
        .testTarget(name: "PlacementCoreTests", dependencies: ["PlacementCore"], path: "PlacementTests"),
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
