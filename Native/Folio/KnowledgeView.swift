import SwiftUI

struct KnowledgeView: View {
    @EnvironmentObject private var store: FolioStore
    var canvas: Bool
    @State private var scale: CGFloat = 1
    @State private var dragOffsets: [String: CGSize] = [:]
    private let board = CGSize(width: 1400, height: 1000)
    private func point(_ note: Note, index: Int) -> CGPoint {
        if canvas { return CGPoint(x: note.canvasX ?? Double(180 + (index % 4) * 320), y: note.canvasY ?? Double(160 + (index / 4) * 220)) }
        let angle = Double(index) / Double(max(store.notes.count, 1)) * .pi * 2
        return CGPoint(x: 700 + cos(angle) * 430, y: 500 + sin(angle) * 340)
    }
    private func position(_ note: Note, index: Int) -> CGPoint {
        let point = point(note, index: index); let offset = dragOffsets[note.id] ?? .zero
        return CGPoint(x: point.x + offset.width, y: point.y + offset.height)
    }
    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label(canvas ? "캔버스" : "지식 그래프", systemImage: canvas ? "rectangle.3.group" : "point.3.connected.trianglepath.dotted").font(.headline)
                Spacer()
                Button { scale = max(0.4, scale - 0.1) } label: { Image(systemName: "minus.magnifyingglass") }.accessibilityLabel("축소")
                Text("\(Int(scale * 100))%").font(.caption.monospacedDigit()).frame(width: 42)
                Button { scale = min(1.5, scale + 0.1) } label: { Image(systemName: "plus.magnifyingglass") }.accessibilityLabel("확대")
            }.padding()
            Divider()
            ScrollView([.horizontal, .vertical]) {
                ZStack(alignment: .topLeading) {
                    Canvas { context, _ in
                        for (index, note) in store.notes.enumerated() {
                            for title in note.links {
                                if let targetIndex = store.notes.firstIndex(where: { $0.title == title }) {
                                    var path = Path(); path.move(to: position(note, index: index)); path.addLine(to: position(store.notes[targetIndex], index: targetIndex))
                                    context.stroke(path, with: .color(.secondary.opacity(0.3)), lineWidth: 1.5)
                                }
                            }
                        }
                    }.frame(width: board.width, height: board.height)
                    ForEach(Array(store.notes.enumerated()), id: \.element.id) { index, note in
                        if canvas {
                            VStack(alignment: .leading, spacing: 10) {
                                HStack { Image(systemName: "line.3.horizontal").foregroundStyle(.secondary); Text(note.title).font(.headline).lineLimit(1) }
                                Text(note.content).font(.caption).foregroundStyle(.secondary).lineLimit(4)
                                Button("노트 열기 ↗") { store.openLink(note.title) }.font(.caption)
                            }.padding(16).frame(width: 260, height: 170, alignment: .topLeading)
                                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                                .overlay(RoundedRectangle(cornerRadius: 14).stroke(.tint.opacity(0.25)))
                                .shadow(color: .black.opacity(0.06), radius: 10, y: 3)
                                .position(position(note, index: index))
                                .gesture(DragGesture().onChanged { value in dragOffsets[note.id] = value.translation }
                                    .onEnded { value in
                                        let origin = point(note, index: index); var edited = note
                                        edited.canvasX = min(max(140, origin.x + value.translation.width), board.width - 140)
                                        edited.canvasY = min(max(100, origin.y + value.translation.height), board.height - 100)
                                        store.update(edited); dragOffsets[note.id] = nil
                                    })
                        } else {
                            Button { store.openLink(note.title) } label: {
                                VStack(spacing: 10) { Circle().fill(.tint).frame(width: 24 + CGFloat(note.links.count * 3), height: 24 + CGFloat(note.links.count * 3)); Text(note.title).font(.caption).foregroundStyle(.primary).lineLimit(2).frame(width: 155) }
                            }.buttonStyle(.plain).position(position(note, index: index))
                        }
                    }
                }.frame(width: board.width, height: board.height).scaleEffect(scale, anchor: .topLeading)
                    .frame(width: board.width * scale, height: board.height * scale, alignment: .topLeading)
            }.background(.quaternary.opacity(0.2))
            Text(canvas ? "카드를 드래그해 배치하세요. 위치는 보관함에 저장됩니다." : "[[노트 제목]]으로 연결합니다. 노드를 누르면 노트가 열립니다.").font(.caption).foregroundStyle(.secondary).padding(10)
        }.navigationTitle(canvas ? "캔버스" : "그래프")
    }
}
