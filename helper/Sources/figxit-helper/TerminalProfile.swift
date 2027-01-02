import Foundation

struct SideTabs: Equatable {
    let width: CGFloat
    let left: Bool
    let margin: CGFloat
}

struct TerminalProfile {
    private static let iTerm = "com.googlecode.iterm2"
    let physical: Bool
    let padding: CGSize
    let grid: Grid

    init(_ bundleID: String, grid: Grid, ghostty: Ghostty) {
        physical = [Ghostty.bundleID, "net.kovidgoyal.kitty", "com.github.wez.wezterm"].contains(bundleID)
        padding = bundleID == "com.github.wez.wezterm" ? CGSize(width: 1, height: 0.5) : .zero
        self.grid = bundleID == Ghostty.bundleID ? ghostty.padded(grid) : grid
    }

    static func iTermSetting(_ key: String) -> Double? {
        (CFPreferencesCopyAppValue(key as CFString, iTerm as CFString) as? NSNumber)?.doubleValue
    }

    static func sideTabs(_ bundleId: String, setting: (String) -> Double? = iTermSetting) -> SideTabs? {
        guard bundleId == iTerm, let position = setting("TabViewType"), position == 2 || position == 3 else { return nil }
        return SideTabs(width: CGFloat(setting("LeftTabBarWidth") ?? 150).rounded(), left: position == 2, margin: CGFloat(setting("TerminalMargin") ?? 5))
    }
}
