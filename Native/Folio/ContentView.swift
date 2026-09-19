import SwiftUI
import UniformTypeIdentifiers

struct ContentView: View {
    @EnvironmentObject private var store: FolioStore
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    #endif
    @State private var newFolder = false
    @State private var folderName = ""
    @State private var importing = false
    @State private var selectingVault = false
    @State private var exporting = false
    @State private var showSettings = false
    @State private var showTemplates = false
    @State private var exportDocument = ExportDocument()
    @AppStorage("appearance") private var appearance = "system"
    @State private var columnVisibility: NavigationSplitViewVisibility = .all

    private let routes: [(String, String, String)] = [("all", "모든 노트", "note.text"), ("star", "즐겨찾기", "star"), ("daily", "일일 노트", "calendar"), ("graph", "그래프", "point.3.connected.trianglepath.dotted"), ("canvas", "캔버스", "rectangle.3.group"), ("trash", "휴지통", "trash")]
    private var sectionTitle: String { routes.first { $0.0 == store.section }?.1 ?? String(store.section.split(separator: ":", maxSplits: 1).last ?? "노트") }
    var body: some View {
        fileActions
        .sheet(isPresented: $showSettings) { settings }
        .sheet(isPresented: $showTemplates) { templates }
    }
    private var splitView: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) { sidebar } content: { noteList } detail: { detailView }
    }
    private var alerts: some View {
        splitView
        .preferredColorScheme(appearance == "dark" ? .dark : appearance == "light" ? .light : nil)
        .onChange(of: store.section) { _, _ in
            if !store.filtered.contains(where: { $0.id == store.selection }) { store.selection = nil }
        }
        .alert("새 폴더", isPresented: $newFolder) { TextField("폴더 이름", text: $folderName); Button("추가") { store.addFolder(folderName); folderName = "" }; Button("취소", role: .cancel) {} }
        .alert("작업을 완료하지 못했습니다", isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) { Button("확인") { store.error = nil } } message: { Text(store.error ?? "") }
    }
    private var fileActions: some View {
        alerts
        .fileImporter(isPresented: $importing, allowedContentTypes: [.json, .plainText, UTType(filenameExtension: "md") ?? .plainText], allowsMultipleSelection: true) { result in switch result { case .success(let urls): store.importFiles(urls); case .failure(let error): store.error = error.localizedDescription } }
        .fileImporter(isPresented: $selectingVault, allowedContentTypes: [.folder]) { result in switch result { case .success(let url): store.changeVault(url); case .failure(let error): store.error = error.localizedDescription } }
        .fileExporter(isPresented: $exporting, document: exportDocument, contentType: .json, defaultFilename: "folio-backup-" + Note.dayTitle()) { result in if case .failure(let error) = result { store.error = error.localizedDescription } }
    }
    private var sidebar: some View {
            List(selection: Binding<String?>(get: { store.section }, set: { if let value = $0 { store.section = value } })) {
                Section {
                    Label { Text("folio.").font(.system(size: 29, weight: .bold, design: .rounded)) } icon: { Image(systemName: "leaf.fill").foregroundStyle(.tint) }.padding(.vertical, 12)
                    ForEach(routes, id: \.0) { route in NavigationLink(value: route.0) { Label(route.1, systemImage: route.2) } }
                }
                Section("내 폴더") {
                    ForEach(store.vault.folders, id: \.self) { folder in NavigationLink(value: "folder:" + folder) { Label(folder, systemImage: "folder") } }
                    Button { newFolder = true } label: { Label("폴더 추가", systemImage: "plus") }.buttonStyle(.plain)
                }
                Section("태그") {
                    ForEach(store.tags, id: \.self) { tag in NavigationLink(value: "tag:" + tag) { Label(tag, systemImage: "number") } }
                }
            }
            .navigationTitle("나의 작업 공간")
            .navigationSplitViewColumnWidth(min: 190, ideal: 220, max: 300)
            .safeAreaInset(edge: .bottom) {
                VStack(alignment: .leading, spacing: 12) {
                    Label(store.status, systemImage: store.status.contains("실패") ? "exclamationmark.triangle" : "checkmark.circle").font(.caption).foregroundStyle(.secondary)
                    Button { showSettings = true } label: { Label("설정 및 백업", systemImage: "gearshape") }
                }.frame(maxWidth: .infinity, alignment: .leading).padding().background(.bar)
            }
    }
    @ViewBuilder private var noteList: some View {
            if store.section == "graph" || store.section == "canvas" {
                #if os(iOS)
                if sizeClass == .compact { KnowledgeView(canvas: store.section == "canvas") } else { knowledgePlaceholder }
                #else
                knowledgePlaceholder
                #endif
            } else {
                List(selection: $store.selection) {
                    ForEach(store.filtered) { note in
                        NavigationLink(value: note.id) {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack { Text(note.title.isEmpty ? "제목 없는 노트" : note.title).font(.headline); Spacer(); if note.star { Image(systemName: "star.fill").foregroundStyle(.orange).font(.caption) } }
                            Text(note.content.replacingOccurrences(of: "#", with: "")).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                            HStack { Text(note.folder.isEmpty ? "미분류" : note.folder); Spacer(); Text(note.modified, style: .date) }.font(.caption2).foregroundStyle(.tertiary)
                        }.padding(.vertical, 7)
                        }
                        .contextMenu { Button(note.deleted ? "복원" : "휴지통으로 이동") { store.trash(note) } }
                    }
                }
                .navigationTitle(sectionTitle)
                .navigationSplitViewColumnWidth(min: 240, ideal: 300, max: 400)
                .searchable(text: $store.query, prompt: "제목, 내용, 태그 검색")
                .overlay { if store.filtered.isEmpty { ContentUnavailableView.search(text: store.query) } }
                .toolbar {
                    ToolbarItemGroup(placement: .primaryAction) {
                        Menu { Button("새 노트") { store.create() }; Button("오늘의 노트") { store.daily() }; Button("템플릿으로 시작") { showTemplates = true } } label: { Image(systemName: "plus") }.accessibilityLabel("노트 만들기")
                    }
                }
            }
    }
    @ViewBuilder private var detailView: some View {
            if store.section == "graph" { KnowledgeView(canvas: false) }
            else if store.section == "canvas" { KnowledgeView(canvas: true) }
            else if let id = store.selection, store.vault.notes.contains(where: { $0.id == id }) { NoteEditor(id: id).id(id) }
            else { ContentUnavailableView { Label("좋은 생각은, 기록에서 시작돼요.", systemImage: "leaf") } description: { Text("노트를 선택하거나 새로운 생각을 남겨보세요.") } actions: { Button("새 노트") { store.create() }.buttonStyle(.borderedProminent) } }
    }

    private var knowledgePlaceholder: some View {
                VStack(spacing: 16) {
                    Image(systemName: store.section == "graph" ? "point.3.connected.trianglepath.dotted" : "rectangle.3.group").font(.largeTitle).foregroundStyle(.tint)
                    Text(sectionTitle).font(.title2.bold())
                    Text(store.section == "graph" ? "노트의 연결 관계를 살펴보세요." : "카드를 드래그해 생각을 배치하세요.").foregroundStyle(.secondary)
                }.frame(maxWidth: .infinity, maxHeight: .infinity).navigationTitle(sectionTitle)
    }
    private var settings: some View {
        NavigationStack {
            Form {
                Section("보관함") {
                    LabeledContent("위치", value: store.directory.path).font(.caption).textSelection(.enabled)
                    Button("다른 보관함 폴더 열기") { showSettings = false; selectingVault = true }
                    Text("보관함은 folio-vault.json, Attachments, History로 구성됩니다. 자동 클라우드 동기화는 제공하지 않습니다.").font(.caption).foregroundStyle(.secondary)
                }
                Section("가져오기 및 내보내기") {
                    Button("Markdown / Folio JSON 가져오기") { showSettings = false; importing = true }
                    Button("노트 JSON 백업") {
                        do { exportDocument = ExportDocument(data: try JSONEncoder().encode(store.vault)); showSettings = false; exporting = true }
                        catch { store.error = error.localizedDescription }
                    }
                    Text("JSON에는 첨부파일과 버전 이력이 포함되지 않습니다. 전체 백업은 보관함 폴더 전체를 복사하세요. 가져오기는 기존 노트에 추가됩니다.").font(.caption).foregroundStyle(.secondary)
                }
                Section("화면") { Picker("테마", selection: $appearance) { Text("시스템").tag("system"); Text("라이트").tag("light"); Text("다크").tag("dark") } }
                Section { Text("Folio Native 1.0 · 나의 생각이 연결되는 곳").font(.caption).foregroundStyle(.secondary) }
            }.formStyle(.grouped).navigationTitle("설정 및 백업")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("완료") { showSettings = false } } }
        }.frame(minWidth: 320, idealWidth: 540, minHeight: 480)
    }
    private var templates: some View {
        NavigationStack {
            List {
                templateButton("회의록", icon: "person.2", content: "# 회의록\n\n## 참석자\n\n## 안건\n\n## 결정 사항\n\n## 다음 행동\n- [ ] ")
                templateButton("독서 노트", icon: "book", content: "# 독서 노트\n\n## 책 정보\n\n## 핵심 생각\n\n## 기억할 문장\n> \n\n## 나의 생각\n")
                templateButton("프로젝트", icon: "tray.full", content: "# 프로젝트\n\n## 목표\n\n## 계획\n- [ ] \n\n## 진행 기록\n\n## 회고\n")
            }.navigationTitle("템플릿")
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("닫기") { showTemplates = false } } }
        }.frame(minWidth: 320, idealWidth: 440, minHeight: 320)
    }
    private func templateButton(_ title: String, icon: String, content: String) -> some View {
        Button { store.create(title: title, content: content); showTemplates = false } label: { Label(title, systemImage: icon).padding(.vertical, 10) }
    }
}
