import SwiftUI
import UniformTypeIdentifiers

@MainActor
final class FolioStore: ObservableObject {
    @Published var vault = Vault()
    @Published var selection: String?
    @Published var query = ""
    @Published var section = "all"
    @Published var error: String?
    @Published var status = "불러오는 중"
    @Published var directory: URL
    private var repository: VaultRepository
    private var accessedURL: URL?
    private var pending: Task<Void, Never>?
    private var dirty = false
    private var lastSnapshot: [String: Date] = [:]

    init() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Folio/Vault", isDirectory: true)
        var location = base
        if let bookmark = UserDefaults.standard.data(forKey: "vaultBookmark") {
            var stale = false
            #if os(macOS)
            let options: URL.BookmarkResolutionOptions = [.withSecurityScope]
            #else
            let options: URL.BookmarkResolutionOptions = []
            #endif
            if let saved = try? URL(resolvingBookmarkData: bookmark, options: options, bookmarkDataIsStale: &stale), saved.startAccessingSecurityScopedResource() {
                location = saved; accessedURL = saved
            }
        }
        directory = location; repository = VaultRepository(directory: location)
        load()
    }
    var notes: [Note] { vault.notes.filter { !$0.deleted } }
    var tags: [String] { Array(Set(notes.flatMap(\.tags).filter { !$0.isEmpty })).sorted() }
    var filtered: [Note] {
        vault.notes.filter { note in
            if section == "trash" { return note.deleted }
            guard !note.deleted else { return false }
            if section == "star" { return note.star }
            if section == "daily" { return note.tags.contains("일일노트") || note.title.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil }
            if section.hasPrefix("folder:") { return note.folder == String(section.dropFirst(7)) }
            if section.hasPrefix("tag:") { return note.tags.contains(String(section.dropFirst(4))) }
            return true
        }.filter { query.isEmpty || ($0.title + " " + $0.content + " " + $0.tags.joined(separator: " ")).localizedCaseInsensitiveContains(query) }
            .sorted { $0.updated > $1.updated }
    }
    func load() {
        do { vault = try repository.load(); selection = notes.first?.id; status = "이 기기에 저장됨" }
        catch { self.error = error.localizedDescription; status = "불러오기 실패" }
    }
    func update(_ note: Note) {
        guard let index = vault.notes.firstIndex(where: { $0.id == note.id }) else { return }
        if Date().timeIntervalSince(lastSnapshot[note.id] ?? .distantPast) > 300 {
            do { try repository.snapshot(vault.notes[index]); lastSnapshot[note.id] = Date() }
            catch { self.error = "이전 버전 보관 실패: \(error.localizedDescription)" }
        }
        var note = note; note.updated = Date().timeIntervalSince1970 * 1000
        vault.notes[index] = note; scheduleSave()
    }
    func scheduleSave() {
        dirty = true; status = "저장 중…"; pending?.cancel()
        pending = Task { try? await Task.sleep(for: .milliseconds(500)); guard !Task.isCancelled else { return }; _ = flush() }
    }
    @discardableResult func flush() -> Bool {
        pending?.cancel()
        guard dirty else { return true }
        do { vault.revision = UUID(); try repository.save(vault); dirty = false; status = "저장됨"; return true }
        catch { self.error = error.localizedDescription; status = "저장 실패 — 백업 필요"; return false }
    }
    func create(title: String = "제목 없는 노트", content: String = "", tags: [String] = []) {
        let folder = section.hasPrefix("folder:") ? String(section.dropFirst(7)) : ""
        let note = Note(title: title, content: content, folder: folder, tags: tags)
        vault.notes.insert(note, at: 0); selection = note.id; if !section.hasPrefix("folder:") && section != "daily" { section = "all" }; query = ""
        scheduleSave()
    }
    func daily() {
        let title = Note.dayTitle()
        section = "daily"
        if let note = notes.first(where: { $0.title == title }) { selection = note.id }
        else { create(title: title, content: "# \(title)\n\n## 오늘의 기록\n\n## 할 일\n- [ ] \n\n## 감사한 일\n", tags: ["일일노트"]) }
    }
    func openLink(_ title: String) {
        section = "all"; query = ""
        if let match = notes.first(where: { $0.title == title }) { selection = match.id }
        else { create(title: title) }
    }
    func addFolder(_ name: String) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !vault.folders.contains(name) else { return }
        vault.folders.append(name); scheduleSave()
    }
    func trash(_ note: Note) { var note = note; note.deleted.toggle(); update(note); selection = nil }
    func purge(_ note: Note) { vault.notes.removeAll { $0.id == note.id }; selection = nil; scheduleSave() }
    func history(_ note: Note) -> [NoteSnapshot] {
        do { return try repository.history(for: note.id) } catch { self.error = error.localizedDescription; return [] }
    }
    func restore(_ snapshot: NoteSnapshot) {
        guard let current = vault.notes.first(where: { $0.id == snapshot.note.id }) else { return }
        do { try repository.snapshot(current); update(snapshot.note) } catch { self.error = error.localizedDescription }
    }
    func attach(_ urls: [URL], to id: String) {
        guard var note = vault.notes.first(where: { $0.id == id }) else { return }
        for url in urls {
            let access = url.startAccessingSecurityScopedResource(); defer { if access { url.stopAccessingSecurityScopedResource() } }
            do { let attachment = try repository.attach(url); note.attachments = (note.attachments ?? []) + [attachment] }
            catch { self.error = error.localizedDescription }
        }
        update(note)
    }
    func attachmentURL(_ attachment: Attachment) -> URL { repository.attachmentsDirectory.appendingPathComponent(attachment.filename) }
    func importFiles(_ urls: [URL]) {
        do {
            var incoming: [Note] = []; var folders = vault.folders
            for url in urls {
                let access = url.startAccessingSecurityScopedResource(); defer { if access { url.stopAccessingSecurityScopedResource() } }
                let data = try Data(contentsOf: url)
                if url.pathExtension.lowercased() == "json" {
                    let imported = try repository.importNotes(data)
                    for var note in imported.notes {
                        note.id = UUID().uuidString; note.attachments = [] // JSON never includes attachment bytes.
                        incoming.append(note)
                    }
                    folders += imported.folders
                } else {
                    guard let content = String(data: data, encoding: .utf8) else { throw VaultError.invalidData }
                    incoming.append(Note(title: url.deletingPathExtension().lastPathComponent, content: content))
                }
            }
            vault.notes += incoming; vault.folders = Array(Set(folders)).sorted(); scheduleSave()
        } catch { self.error = error.localizedDescription }
    }
    func changeVault(_ url: URL) {
        guard flush() else { return }
        let access = url.startAccessingSecurityScopedResource()
        do {
            let candidate = VaultRepository(directory: url)
            let loaded = try candidate.load()
            #if os(macOS)
            let options: URL.BookmarkCreationOptions = [.withSecurityScope]
            #else
            let options: URL.BookmarkCreationOptions = [.minimalBookmark]
            #endif
            let bookmark = try url.bookmarkData(options: options, includingResourceValuesForKeys: nil, relativeTo: nil)
            accessedURL?.stopAccessingSecurityScopedResource(); accessedURL = access ? url : nil
            UserDefaults.standard.set(bookmark, forKey: "vaultBookmark")
            repository = candidate; directory = url; vault = loaded; selection = notes.first?.id; lastSnapshot = [:]; section = "all"; query = ""; status = "보관함 열림"
        } catch { if access { url.stopAccessingSecurityScopedResource() }; self.error = error.localizedDescription }
    }
}

struct ExportDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.json, .plainText] }
    var data: Data
    init(data: Data = Data()) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}
