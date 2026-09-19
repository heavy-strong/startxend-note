import SwiftUI

struct MarkdownView: View {
    let content: String
    var openLink: (String) -> Void
    var toggleTask: (Int) -> Void
    private struct Block: Identifiable {
        var id: Int
        var text: String
        var kind: String
        var level: Int = 0
    }
    fileprivate struct InlinePart: Identifiable {
        enum Kind { case text, link(title: String) }
        let id = UUID()
        let value: String
        let kind: Kind
    }
    private var blocks: [Block] {
        var result: [Block] = []; var code: [String]?; var codeStart = 0
        for (index, line) in content.components(separatedBy: "\n").enumerated() {
            if line.hasPrefix("```") {
                if let lines = code { result.append(Block(id: codeStart, text: lines.joined(separator: "\n"), kind: "code")); code = nil }
                else { code = []; codeStart = index }
            } else if code != nil { code?.append(line) }
            else if line.hasPrefix("#") {
                let level = line.prefix(while: { $0 == "#" }).count
                result.append(Block(id: index, text: String(line.dropFirst(level)).trimmingCharacters(in: .whitespaces), kind: "heading", level: level))
            } else if line.hasPrefix("- [ ] ") || line.hasPrefix("- [x] ") || line.hasPrefix("- [X] ") { result.append(Block(id: index, text: line, kind: "task")) }
            else if line.hasPrefix("> ") { result.append(Block(id: index, text: String(line.dropFirst(2)), kind: "quote")) }
            else { result.append(Block(id: index, text: line, kind: "text")) }
        }
        if let lines = code { result.append(Block(id: codeStart, text: lines.joined(separator: "\n"), kind: "code")) }
        return result
    }
    var body: some View {
        LazyVStack(alignment: .leading, spacing: 12) {
            ForEach(blocks) { block in
                switch block.kind {
                case "heading": WikiText(text: block.text, openLink: openLink)
                    .font(block.level == 1 ? .title.bold() : block.level == 2 ? .title2.bold() : .headline)
                    .padding(.top, 8)
                case "code": ScrollView(.horizontal) { Text(block.text).font(.system(.callout, design: .monospaced)).textSelection(.enabled).padding(14) }.background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
                case "task": HStack(alignment: .top) { Button { toggleTask(block.id) } label: { Image(systemName: block.text.hasPrefix("- [ ]") ? "square" : "checkmark.square.fill") }.buttonStyle(.plain).accessibilityLabel("할 일 완료 상태 변경"); WikiText(text: String(block.text.dropFirst(6)), openLink: openLink) }
                case "quote": HStack { Rectangle().fill(.tint).frame(width: 3); WikiText(text: block.text, openLink: openLink).foregroundStyle(.secondary).padding(.vertical, 6) }.fixedSize(horizontal: false, vertical: true)
                default:
                    if block.text == "---" { Divider() }
                    else if block.text.isEmpty { Spacer().frame(height: 5) }
                    else { WikiText(text: block.text.hasPrefix("- ") ? "• " + String(block.text.dropFirst(2)) : block.text, openLink: openLink) }
                }
            }
        }
    }
}

/// Uses actual Buttons rather than AttributedString links.  On macOS an
/// attributed custom-scheme link can be rendered as plain text, so this keeps
/// wiki links reliably clickable on both platforms.
private struct WikiText: View {
    let text: String
    let openLink: (String) -> Void
    private var parts: [MarkdownView.InlinePart] {
        let pattern = #"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]"#
        let regex = try! NSRegularExpression(pattern: pattern)
        var result: [MarkdownView.InlinePart] = []
        var cursor = text.startIndex
        for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let full = Range(match.range, in: text), let targetRange = Range(match.range(at: 1), in: text) else { continue }
            if cursor < full.lowerBound { result.append(.init(value: String(text[cursor..<full.lowerBound]), kind: .text)) }
            let target = String(text[targetRange]).trimmingCharacters(in: .whitespacesAndNewlines)
            let label = Range(match.range(at: 2), in: text).map { String(text[$0]) } ?? target
            result.append(.init(value: label, kind: .link(title: target)))
            cursor = full.upperBound
        }
        if cursor < text.endIndex { result.append(.init(value: String(text[cursor...]), kind: .text)) }
        return result.isEmpty ? [.init(value: text, kind: .text)] : result
    }
    var body: some View {
        InlineFlow(spacing: 2) {
            ForEach(parts) { part in
                switch part.kind {
                case .text:
                    Text(part.value)
                case .link(let title):
                    Button(part.value) { openLink(title) }
                        .buttonStyle(.plain)
                        .foregroundStyle(.tint)
                        .underline()
                        .accessibilityLabel("노트 열기: \(title)")
                }
            }
        }
    }
}

private struct InlineFlow: Layout {
    var spacing: CGFloat = 2
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .greatestFiniteMagnitude
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > width { x = 0; y += rowHeight + spacing; rowHeight = 0 }
            x += size.width + (x == 0 ? 0 : spacing); rowHeight = max(rowHeight, size.height)
        }
        return CGSize(width: proposal.width ?? x, height: y + rowHeight)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX { x = bounds.minX; y += rowHeight + spacing; rowHeight = 0 }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing; rowHeight = max(rowHeight, size.height)
        }
    }
}
