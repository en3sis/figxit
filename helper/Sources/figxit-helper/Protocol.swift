import Foundation

struct Grid: Decodable {
    let cols: Int
    let rows: Int
    let col: Int
    let row: Int
    let cellPxW: Double?
    let cellPxH: Double?
    let padX: Double?
    let padY: Double?
    let pane: Bool?
    let right: Bool?
}

struct Item: Decodable {
    let label: String
    let detail: String?
    let icon: String?
    let tint: String?
}

struct Request: Decodable {
    let cmd: String
    let id: Int?
    let pid: Int?
    let client: Int?
    let grid: Grid?
    let items: [Item]?
    let selected: Int?
    let caret: Int?
}

struct RequestID: Decodable {
    let id: Int?
}

struct PopupEvent: Encodable {
    let event: String
    let id: Int
}

struct CaretReply: Decodable {
    let id: Int
    let bundle: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct Rect: Encodable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double

    init(_ r: CGRect) {
        x = Double(r.minX)
        y = Double(r.minY)
        w = Double(r.width)
        h = Double(r.height)
    }
}

struct AXNode: Encodable {
    let depth: Int
    let role: String
    let frame: Rect?
}

struct Placement: Encodable {
    let source: String
    let surface: Rect
    let cellW: Double
    let cellH: Double
    let x: Double
    let yTop: Double
    let yBelow: Double
}

struct ProbeReply: Encodable {
    let app: String?
    let bundleId: String?
    let axTrusted: Bool
    let scale: Double
    let cgWindow: Rect?
    let axWindow: Rect?
    let axFocused: AXNode?
    let axTree: [AXNode]
    let placement: Placement?
    let split: Bool?
}

struct StatusReply: Encodable {
    let ok: Bool
    let error: String?
    let placement: Placement?
}
