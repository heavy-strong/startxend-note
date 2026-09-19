import XCTest
@testable import FolioCore

final class FolioCoreTests: XCTestCase {
    private func temp() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }
    func testSaveAndReloadUnicodeAndAttachments() throws {
        let dir = try temp(); let repo = VaultRepository(directory: dir)
        var vault = try repo.load(); vault.notes[0].content = "한글 [[연결|이름]] 👋"; try repo.save(vault)
        let other = VaultRepository(directory: dir)
        XCTAssertEqual(try other.load(), vault)
        XCTAssertEqual(vault.notes[0].links, ["연결"])
    }
    func testConcurrentSaveRejectsLostUpdates() throws {
        let dir = try temp(); let a = VaultRepository(directory: dir)
        var original = try a.load(); try a.save(original)
        let b = VaultRepository(directory: dir); var newer = try b.load()
        newer.notes[0].title = "다른 창"; try b.save(newer)
        original.notes[0].title = "현재 창"
        XCTAssertThrowsError(try a.save(original))
        XCTAssertEqual(try VaultRepository(directory: dir).load(), newer)
    }
    func testCorruptionCannotBeOverwritten() throws {
        let dir = try temp(); let repo = VaultRepository(directory: dir)
        let corrupted = Data("broken JSON".utf8); try corrupted.write(to: repo.document)
        XCTAssertThrowsError(try repo.load())
        XCTAssertThrowsError(try repo.save(.welcome))
        XCTAssertEqual(try Data(contentsOf: repo.document), corrupted)
    }
    func testHistoryPreservesPreviousVersion() throws {
        let repo = VaultRepository(directory: try temp()); var note = Note(title: "원본", content: "old")
        try repo.snapshot(note); note.content = "new"
        let history = try repo.history(for: note.id)
        XCTAssertEqual(history.count, 1); XCTAssertEqual(history[0].note.content, "old")
    }
    func testBackupRejectsAttachmentTraversalAndDuplicateIDs() throws {
        var vault = Vault.welcome
        vault.notes[0].attachments = [Attachment(name: "bad", filename: "../private")]
        XCTAssertThrowsError(try vault.validate())
        vault = .welcome; vault.notes.append(vault.notes[0])
        XCTAssertThrowsError(try vault.validate())
    }
    func testWebBackupInteroperability() throws {
        let data = Data(##"{"folders":["프로젝트"],"notes":[{"id":"web-id","title":"웹 노트","content":"# 본문","folder":"프로젝트","tags":["web"],"star":false,"deleted":false,"created":1234,"updated":5678}]}"##.utf8)
        let repo = VaultRepository(directory: try temp()); let vault = try repo.importNotes(data)
        XCTAssertEqual(vault.notes.first?.title, "웹 노트"); XCTAssertNil(vault.notes.first?.attachments)
    }
    func testAttachmentCopyKeepsOriginalAndContent() throws {
        let dir = try temp(); let file = dir.appendingPathComponent("test.txt"); let data = Data("첨부".utf8); try data.write(to: file)
        let repo = VaultRepository(directory: dir.appendingPathComponent("vault"))
        let attachment = try repo.attach(file)
        XCTAssertEqual(attachment.name, "test.txt")
        XCTAssertEqual(try Data(contentsOf: repo.attachmentsDirectory.appendingPathComponent(attachment.filename)), data)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
    }
}
