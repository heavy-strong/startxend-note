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
                case "heading": Text(inline(block.text)).font(block.level == 1 ? .title.bold() : block.level == 2 ? .title2.bold() : .headline).padding(.top, 8)
                case "code": ScrollView(.horizontal) { Text(block.text).font(.system(.callout, design: .monospaced)).textSelection(.enabled).padding(14) }.background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
                case "task": HStack(alignment: .top) { Button { toggleTask(block.id) } label: { Image(systemName: block.text.hasPrefix("- [ ]") ? "square" : "checkmark.square.fill") }.buttonStyle(.plain).accessibilityLabel("할 일 완료 상태 변경"); Text(inline(String(block.text.dropFirst(6)))) }
                case "quote": HStack { Rectangle().fill(.tint).frame(width: 3); Text(inline(block.text)).foregroundStyle(.secondary).padding(.vertical, 6) }.fixedSize(horizontal: false, vertical: true)
                default:
                    if block.text == "---" { Divider() }
                    else if block.text.isEmpty { Spacer().frame(height: 5) }
                    else { Text(inline(block.text.hasPrefix("- ") ? "• " + block.text.dropFirst(2) : block.text)).textSelection(.enabled) }
                }
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == "folio", let components = URLComponents(url: url, resolvingAgainstBaseURL: false), let title = components.queryItems?.first(where: { $0.name == "title" })?.value { openLink(title); return .handled }
            if ["https", "http", "mailto"].contains(url.scheme ?? "") { return .systemAction }
            return .discarded
        })
    }
    private func inline(_ text: String) -> AttributedString {
        let regex = try! NSRegularExpression(pattern: #"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]"#)
        var output = AttributedString(); var cursor = text.startIndex
        for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let full = Range(match.range, in: text), let targetRange = Range(match.range(at: 1), in: text) else { continue }
            output += markdown(String(text[cursor..<full.lowerBound]))
            let target = String(text[targetRange]).trimmingCharacters(in: .whitespaces)
            let label = Range(match.range(at: 2), in: text).map { String(text[$0]) } ?? target
            var link = AttributedString(label); var url = URLComponents(); url.scheme = "folio"; url.host = "note"; url.queryItems = [URLQueryItem(name: "title", value: target)]
            link.link = url.url; output += link; cursor = full.upperBound
        }
        output += markdown(String(text[cursor...])); return output
    }
    private func markdown(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }
}
