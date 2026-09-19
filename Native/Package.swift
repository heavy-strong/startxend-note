// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "FolioCore", platforms: [.macOS(.v14), .iOS(.v17)], products: [.library(name: "FolioCore", targets: ["FolioCore"])], targets: [.target(name: "FolioCore", path: "Folio", exclude: ["FolioApp.swift", "FolioStore.swift", "ContentView.swift", "NoteEditor.swift", "KnowledgeView.swift", "MarkdownView.swift", "Folio.entitlements", "MacInfo.plist"], sources: ["Models.swift", "VaultRepository.swift"]), .testTarget(name: "FolioCoreTests", dependencies: ["FolioCore"], path: "Tests/FolioCoreTests")])
