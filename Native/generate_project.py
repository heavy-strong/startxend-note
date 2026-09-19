from pathlib import Path
import hashlib
root = Path(__file__).parent

def ident(name): return hashlib.sha1(name.encode()).hexdigest()[:24].upper()
def quote(text): return '"' + text + '"'
objects = []
def add(name, body):
    objects.append(f'{ident(name)} = {{ {body} }};')
    return ident(name)
files = sorted((root / 'Folio').glob('*.swift'))
refs=[]; builds=[]
for f in files:
    ref=add('file:'+f.name,f'isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = {f.name}; sourceTree = "<group>";')
    refs.append(ref)
    builds.append(add('build:'+f.name,f'isa = PBXBuildFile; fileRef = {ref};'))
product=add('product','isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = Folio.app; sourceTree = BUILT_PRODUCTS_DIR;')
sources=add('sources','isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = ('+','.join(builds)+'); runOnlyForDeploymentPostprocessing = 0;')
frameworks=add('frameworks','isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0;')
resources=add('resources','isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0;')
sourcegroup=add('sourcegroup','isa = PBXGroup; children = ('+','.join(refs)+'); path = Folio; sourceTree = "<group>";')
products=add('products',f'isa = PBXGroup; children = ({product}); name = Products; sourceTree = "<group>";')
group=add('group',f'isa = PBXGroup; children = ({sourcegroup},{products}); sourceTree = "<group>";')
projectconfigs=[]; targetconfigs=[]
for mode in ['Debug','Release']:
    projectconfigs.append(add('project'+mode, 'isa = XCBuildConfiguration; buildSettings = { CLANG_ENABLE_MODULES = YES; SWIFT_VERSION = 5.0; SWIFT_OPTIMIZATION_LEVEL = '+ ('"-Onone"' if mode=='Debug' else '"-O"') + '; }; name = '+mode+';'))
    settings={
      'PRODUCT_NAME':'Folio', 'PRODUCT_BUNDLE_IDENTIFIER':'com.startxend.folio',
      'SUPPORTED_PLATFORMS':'"iphoneos iphonesimulator macosx"', 'SDKROOT':'auto',
      'MACOSX_DEPLOYMENT_TARGET':'14.0', 'IPHONEOS_DEPLOYMENT_TARGET':'17.0',
      'TARGETED_DEVICE_FAMILY':'"1,2"', 'GENERATE_INFOPLIST_FILE':'YES',
      'INFOPLIST_KEY_CFBundleDisplayName':'Folio', 'MARKETING_VERSION':'1.0.0', 'CURRENT_PROJECT_VERSION':'1',
      'INFOPLIST_KEY_LSApplicationCategoryType':'"public.app-category.productivity"',
      'INFOPLIST_KEY_UIApplicationSceneManifest_Generation':'YES', 'INFOPLIST_KEY_UILaunchScreen_Generation':'YES',
      'INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone':'"UIInterfaceOrientationPortrait UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight"',
      'INFOPLIST_KEY_UISupportedInterfaceOrientations_iPad':'"UIInterfaceOrientationPortrait UIInterfaceOrientationPortraitUpsideDown UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight"',
      'CODE_SIGN_STYLE':'Automatic', 'ENABLE_HARDENED_RUNTIME':'YES',
      '"CODE_SIGN_ENTITLEMENTS[sdk=macosx*]"':'Folio/Folio.entitlements',
      'SWIFT_EMIT_LOC_STRINGS':'YES', 'ENABLE_PREVIEWS':'YES', 'SUPPORTS_MACCATALYST':'NO',
      'LD_RUNPATH_SEARCH_PATHS':'"$(inherited) @executable_path/Frameworks @executable_path/../Frameworks"'
    }
    targetconfigs.append(add('target'+mode, 'isa = XCBuildConfiguration; buildSettings = { '+' '.join(k+' = '+v+';' for k,v in settings.items())+' }; name = '+mode+';'))
pc=add('pc','isa = XCConfigurationList; buildConfigurations = ('+','.join(projectconfigs)+'); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release;')
tc=add('tc','isa = XCConfigurationList; buildConfigurations = ('+','.join(targetconfigs)+'); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release;')
target=add('target',f'isa = PBXNativeTarget; buildConfigurationList = {tc}; buildPhases = ({sources},{frameworks},{resources}); buildRules = (); dependencies = (); name = Folio; productName = Folio; productReference = {product}; productType = "com.apple.product-type.application";')
project=add('project',f'isa = PBXProject; attributes = {{ LastUpgradeCheck = 1640; }}; buildConfigurationList = {pc}; compatibilityVersion = "Xcode 14.0"; developmentRegion = ko; hasScannedForEncodings = 0; knownRegions = (ko,en,Base); mainGroup = {group}; productRefGroup = {products}; projectDirPath = ""; projectRoot = ""; targets = ({target});')
(root/'Folio.xcodeproj/project.pbxproj').write_text('// !$*UTF8*$!\n{ archiveVersion = 1; classes = {}; objectVersion = 56; objects = {\n'+'\n'.join(objects)+f'\n}}; rootObject = {project}; }}\n')
(root/'Folio.xcodeproj/xcshareddata/xcschemes/Folio.xcscheme').write_text(f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="1640" version="1.3">
<BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES"><BuildActionEntries><BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES"><BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{target}" BuildableName="Folio.app" BlueprintName="Folio" ReferencedContainer="container:Folio.xcodeproj"/></BuildActionEntry></BuildActionEntries></BuildAction>
<LaunchAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" launchStyle="0" useCustomWorkingDirectory="NO" ignoresPersistentStateOnLaunch="NO" debugDocumentVersioning="YES" allowLocationSimulation="YES"><BuildableProductRunnable runnableDebuggingMode="0"><BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{target}" BuildableName="Folio.app" BlueprintName="Folio" ReferencedContainer="container:Folio.xcodeproj"/></BuildableProductRunnable></LaunchAction>
<ProfileAction buildConfiguration="Release" shouldUseLaunchSchemeArgsEnv="YES" useCustomWorkingDirectory="NO" debugDocumentVersioning="YES"/>
<AnalyzeAction buildConfiguration="Debug"/><ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/>
</Scheme>''')
