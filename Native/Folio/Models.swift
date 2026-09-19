import Foundation

struct Attachment: Codable, Identifiable, Hashable {
    var id: UUID = UUID()
    var name: String
    var filename: String
}

struct Note: Codable, Identifiable, Hashable {
    var id: String = UUID().uuidString
    var title: String
    var content: String = ""
    var folder: String = ""
    var tags: [String] = []
    var star: Bool = false
    var created: Double = Date().timeIntervalSince1970 * 1000
    var updated: Double = Date().timeIntervalSince1970 * 1000
    var deleted: Bool = false
    var attachments: [Attachment]? = []
    var canvasX: Double?
    var canvasY: Double?

    var links: [String] {
        let regex = try! NSRegularExpression(pattern: #"\[\[([^\]|]+)(?:\|[^\]]+)?\]\]"#)
        return regex.matches(in: content, range: NSRange(content.startIndex..., in: content)).compactMap {
            Range($0.range(at: 1), in: content).map { String(content[$0]).trimmingCharacters(in: .whitespaces) }
        }
    }
    var modified: Date { Date(timeIntervalSince1970: updated / 1000) }
    static func dayTitle(_ date: Date = Date()) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }
}

struct Vault: Codable, Equatable {
    var notes: [Note] = []
    var folders: [String] = []
    var revision: UUID? = nil
    static var welcome: Vault {
        Vault(notes: [
            Note(title: "나의 생각이 연결되는 곳", content: "# 나만의 지식 공간\n\nFolio 네이티브 앱에 오신 것을 환영해요.\n\nMarkdown으로 기록하고 [[이번 주의 작은 목표]]로 생각을 연결하세요.\n\n## 시작하기\n- [ ] 첫 노트 작성하기\n- [ ] 태그로 분류하기\n- [ ] 백업 만들기\n\n> 작은 기록이 쌓여 새로운 생각이 됩니다.", folder: "일상의 기록", tags: ["시작하기"], star: true),
            Note(title: "이번 주의 작은 목표", content: "# 이번 주의 작은 목표\n\n- [ ] 매일 10분 기록하기\n- [ ] 책 한 권 읽기\n\n[[나의 생각이 연결되는 곳]]", folder: "일상의 기록", tags: ["루틴"])
        ], folders: ["일상의 기록", "프로젝트", "배움과 영감"])
    }
    func validate() throws {
        guard Set(notes.map(\.id)).count == notes.count,
              notes.allSatisfy({ !$0.id.isEmpty && $0.created.isFinite && $0.updated.isFinite && ($0.attachments ?? []).allSatisfy { attachment in
                  attachment.filename == URL(fileURLWithPath: attachment.filename).lastPathComponent && !attachment.filename.contains("..") && !attachment.filename.isEmpty
              } }) else { throw VaultError.invalidData }
    }
}

enum VaultError: LocalizedError {
    case conflict, invalidData, readOnly
    var errorDescription: String? {
        switch self {
        case .conflict: return "다른 창이나 앱에서 보관함을 변경했습니다. 현재 내용을 백업한 뒤 보관함을 다시 열어 주세요. 덮어쓰기는 중단했습니다."
        case .invalidData: return "보관함 데이터 형식이 올바르지 않습니다."
        case .readOnly: return "보관함을 안전하게 읽지 못해 저장을 중단했습니다. 원본 파일을 확인하거나 다른 보관함을 선택해 주세요."
        }
    }
}

struct NoteSnapshot: Codable, Identifiable {
    var id: UUID = UUID()
    var date: Date = Date()
    var note: Note
}
