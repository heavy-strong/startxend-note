import SwiftUI
#if os(macOS)
import AppKit

@MainActor
final class FolioAppDelegate: NSObject, NSApplicationDelegate {
    weak var store: FolioStore?
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        (store?.flush() ?? true) ? .terminateNow : .terminateCancel
    }
}
#endif

@main
struct FolioApp: App {
    #if os(macOS)
    @NSApplicationDelegateAdaptor(FolioAppDelegate.self) private var delegate
    #endif
    @StateObject private var store = FolioStore()
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            ContentView().environmentObject(store)
                .tint(Color(red: 0.23, green: 0.47, blue: 0.35))
                #if os(macOS)
                .frame(minWidth: 850, minHeight: 580)
                .onAppear { delegate.store = store }
                #endif
        }
        .onChange(of: phase) { _, phase in if phase != .active { store.flush() } }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("새 노트") { store.create() }.keyboardShortcut("n")
                Button("오늘의 노트") { store.daily() }.keyboardShortcut("d", modifiers: [.command, .shift])
                Button("저장") { store.flush() }.keyboardShortcut("s")
            }
        }
    }
}
