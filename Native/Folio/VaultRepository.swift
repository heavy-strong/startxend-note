import Foundation

/// An atomically replaced JSON document is the authoritative vault. Markdown is exported on demand.
final class VaultRepository {
    let directory: URL
    var document: URL { directory.appendingPathComponent("folio-vault.json") }
    var attachmentsDirectory: URL { directory.appendingPathComponent("Attachments", isDirectory: true) }
    private(set) var lastData: Data?
    private var canSave = false
    private let encoder: JSONEncoder = {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]; return encoder
    }()
    init(directory: URL) { self.directory = directory }

    func load() throws -> Vault {
        canSave = false
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: document.path) {
            lastData = nil; canSave = true; return Vault.welcome
        }
        let data = try Data(contentsOf: document)
        let vault = try JSONDecoder().decode(Vault.self, from: data)
        try vault.validate()
        lastData = data; canSave = true
        return vault
    }

    func save(_ vault: Vault) throws {
        guard canSave else { throw VaultError.readOnly }
        try vault.validate()
        var error: NSError?
        var operationError: Error?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(writingItemAt: document, options: .forReplacing, error: &error) { url in
            do {
                let disk = FileManager.default.fileExists(atPath: url.path) ? try Data(contentsOf: url) : nil
                guard disk == lastData else { throw VaultError.conflict }
                let data = try encoder.encode(vault)
                try data.write(to: url, options: .atomic)
                lastData = data
            } catch { operationError = error }
        }
        if let error { throw error }
        if let operationError { throw operationError }
    }

    func snapshot(_ note: Note) throws {
        let folder = directory.appendingPathComponent("History", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let snapshot = NoteSnapshot(note: note)
        try encoder.encode(snapshot).write(to: folder.appendingPathComponent(snapshot.id.uuidString + ".json"), options: .atomic)
    }
    func history(for id: String) throws -> [NoteSnapshot] {
        let folder = directory.appendingPathComponent("History", isDirectory: true)
        guard FileManager.default.fileExists(atPath: folder.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
            .map { try JSONDecoder().decode(NoteSnapshot.self, from: Data(contentsOf: $0)) }
            .filter { $0.note.id == id }.sorted { $0.date > $1.date }
    }
    func attach(_ url: URL) throws -> Attachment {
        try FileManager.default.createDirectory(at: attachmentsDirectory, withIntermediateDirectories: true)
        let suffix = url.pathExtension.isEmpty ? "" : "." + url.pathExtension
        let filename = UUID().uuidString + suffix
        try FileManager.default.copyItem(at: url, to: attachmentsDirectory.appendingPathComponent(filename))
        return Attachment(name: url.lastPathComponent, filename: filename)
    }
    func importNotes(_ data: Data) throws -> Vault {
        let vault = try JSONDecoder().decode(Vault.self, from: data)
        try vault.validate()
        return vault
    }
}
