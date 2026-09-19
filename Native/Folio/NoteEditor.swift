import SwiftUI
import UniformTypeIdentifiers
import QuickLook

struct NoteEditor: View {
    @EnvironmentObject private var store: FolioStore
    let id: String
    @State private var mode = "edit"
    @State private var attachments = false
    @State private var quickLook: URL?
    @State private var showHistory = false
    @State private var snapshots: [NoteSnapshot] = []
    @State private var showLinks = false
    @State private var confirmPurge = false
    @State private var exporting = false
    @State private var exportDocument = ExportDocument()
    private var note: Note? { store.vault.notes.first { $0.id == id } }
    private func binding<Value>(_ key: WritableKeyPath<Note, Value>, fallback: Value) -> Binding<Value> {
        Binding(get: { note?[keyPath: key] ?? fallback }, set: { value in guard var edited = note else { return }; edited[keyPath: key] = value; store.update(edited) })
    }
    var body: some View {
        if let note {
            VStack(spacing: 0) {
                if note.deleted {
                    HStack { Label("휴지통에 있는 노트", systemImage: "trash"); Spacer(); Button("복원") { store.trash(note) }; Button("영구 삭제", role: .destructive) { confirmPurge = true } }.padding().background(.orange.opacity(0.1))
                }
                VStack(alignment: .leading, spacing: 14) {
                    TextField("제목 없는 노트", text: binding(\.title, fallback: "")).font(.system(size: 28, weight: .bold)).textFieldStyle(.plain)
                    HStack {
                        Picker("폴더", selection: binding(\.folder, fallback: "")) {
                            Text("미분류").tag("")
                            ForEach(Array(Set(store.vault.folders + (note.folder.isEmpty ? [] : [note.folder]))).sorted(), id: \.self) { Text($0).tag($0) }
                        }.labelsHidden().frame(maxWidth: 180)
                        TextField("태그 (쉼표로 구분)", text: Binding(get: { note.tags.joined(separator: ", ") }, set: { value in var edited = note; edited.tags = value.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "#", with: "") }; store.update(edited) })).font(.caption)
                    }
                    Picker("보기", selection: $mode) { Text("편집").tag("edit"); Text("분할").tag("split"); Text("읽기").tag("read") }.pickerStyle(.segmented).frame(maxWidth: 300)
                    if mode == "edit", !note.links.isEmpty {
                        Menu {
                            ForEach(Array(Set(note.links)).sorted(), id: \.self) { title in
                                Button(title) { store.openLink(title) }
                            }
                        } label: {
                            Label("링크 열기 (\(Set(note.links).count))", systemImage: "link")
                        }
                        .font(.caption)
                        .help("Mac에서는 ⌘를 누른 채 [[문서]]를 클릭해도 열 수 있습니다.")
                    }
                }.padding(22).disabled(note.deleted)
                Divider()
                if mode == "split" {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 0) { editor.frame(minWidth: 290); Divider(); reader(note).frame(minWidth: 290) }
                        VStack(spacing: 0) { editor; Divider(); reader(note) }
                    }
                } else if mode == "read" { reader(note) }
                else { editor }
                if !(note.attachments ?? []).isEmpty {
                    ScrollView(.horizontal) {
                        HStack { ForEach(note.attachments ?? []) { attachment in Button { quickLook = store.attachmentURL(attachment) } label: { Label(attachment.name, systemImage: "paperclip").font(.caption) }.buttonStyle(.bordered) } }.padding(10)
                    }.background(.bar)
                }
                Divider()
                HStack { Text("Markdown · \(note.content.count)자"); Spacer(); Text(store.status) }.font(.caption2).foregroundStyle(.secondary).padding(10)
            }
            .navigationTitle(note.title)
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button { var edited = note; edited.star.toggle(); store.update(edited) } label: { Image(systemName: note.star ? "star.fill" : "star") }.help("즐겨찾기").disabled(note.deleted)
                    Menu {
                        Button("첨부파일 추가", systemImage: "paperclip") { attachments = true }.disabled(note.deleted)
                        Button("연결된 노트와 목차", systemImage: "link") { showLinks = true }
                        Button("이전 버전", systemImage: "clock.arrow.circlepath") { snapshots = store.history(note); showHistory = true }
                        Button("Markdown 내보내기", systemImage: "square.and.arrow.up") { exportDocument = ExportDocument(data: Data(note.content.utf8)); exporting = true }
                        Button(note.deleted ? "복원" : "휴지통으로 이동", systemImage: note.deleted ? "arrow.uturn.backward" : "trash") { store.trash(note) }
                    } label: { Image(systemName: "ellipsis.circle") }.accessibilityLabel("노트 작업")
                }
            }
            .fileImporter(isPresented: $attachments, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in switch result { case .success(let urls): store.attach(urls, to: id); case .failure(let error): store.error = error.localizedDescription } }
            .fileExporter(isPresented: $exporting, document: exportDocument, contentType: UTType(filenameExtension: "md") ?? .plainText, defaultFilename: note.title) { result in if case .failure(let error) = result { store.error = error.localizedDescription } }
            .quickLookPreview($quickLook)
            .confirmationDialog("이 노트를 영구 삭제할까요?", isPresented: $confirmPurge, titleVisibility: .visible) { Button("영구 삭제", role: .destructive) { store.purge(note) }; Button("취소", role: .cancel) {} } message: { Text("목록에서 삭제됩니다. 기존 버전 이력과 첨부파일은 보관함에 유지됩니다.") }
            .sheet(isPresented: $showHistory) {
                NavigationStack {
                    List(snapshots) { snapshot in
                        VStack(alignment: .leading, spacing: 10) {
                            Text(snapshot.date, style: .date).font(.headline) + Text(" ") + Text(snapshot.date, style: .time)
                            Text(snapshot.note.content).lineLimit(4).font(.caption).foregroundStyle(.secondary)
                            Button("이 버전으로 복구") { store.restore(snapshot); showHistory = false }
                        }.padding(.vertical, 8)
                    }.overlay { if snapshots.isEmpty { ContentUnavailableView("이전 버전이 없습니다", systemImage: "clock") } }
                        .navigationTitle("이전 버전")
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("완료") { showHistory = false } } }
                }.frame(minWidth: 320, idealWidth: 520, minHeight: 400)
            }
            .sheet(isPresented: $showLinks) { linksPanel(note) }
        }
    }
    private var editor: some View {
        #if os(macOS)
        LinkAwareTextEditor(text: binding(\.content, fallback: ""), openLink: store.openLink)
            .padding(12)
            .disabled(note?.deleted == true)
        #else
        TextEditor(text: binding(\.content, fallback: ""))
            .font(.system(.body, design: .monospaced))
            .padding(12)
            .disabled(note?.deleted == true)
        #endif
    }
    private func reader(_ note: Note) -> some View {
        ScrollView { MarkdownView(content: note.content, openLink: store.openLink, toggleTask: { index in
            guard !note.deleted else { return }
            var edited = note; var lines = edited.content.components(separatedBy: "\n")
            guard lines.indices.contains(index) else { return }
            if lines[index].hasPrefix("- [ ] ") { lines[index] = lines[index].replacingOccurrences(of: "- [ ] ", with: "- [x] ", range: lines[index].startIndex..<lines[index].index(lines[index].startIndex, offsetBy: 6)) }
            else { lines[index] = "- [ ] " + lines[index].dropFirst(6) }
            edited.content = lines.joined(separator: "\n"); store.update(edited)
        }).padding(22).frame(maxWidth: .infinity, alignment: .leading) }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    private func linksPanel(_ note: Note) -> some View {
        NavigationStack {
            List {
                Section("목차") {
                    ForEach(Array(note.content.components(separatedBy: "\n").enumerated()).filter { $0.element.hasPrefix("#") }, id: \.offset) { _, heading in Text(heading.trimmingCharacters(in: CharacterSet(charactersIn: "# "))).font(.subheadline) }
                }
                Section("나가는 링크") {
                    ForEach(Array(Set(note.links)).sorted(), id: \.self) { title in Button(title) { showLinks = false; store.openLink(title) } }
                }
                Section("백링크") {
                    ForEach(store.notes.filter { $0.id != note.id && $0.links.contains(note.title) }) { source in Button(source.title) { showLinks = false; store.openLink(source.title) } }
                }
            }.navigationTitle("노트 연결").toolbar { ToolbarItem(placement: .confirmationAction) { Button("완료") { showLinks = false } } }
        }.frame(minWidth: 320, idealWidth: 440, minHeight: 400)
    }
}
