; Photo AI Windows kurulumu (Inno Setup 6.6+, koyu sihirbaz için).
; Her şeyi packaging\build_release.bat ile derleyin: önce dist\PhotoAI'ı hazırlar, sonra bu dosyayı derler.
;
; Kurulum dosyasında yalnızca Photo AI'ın kendi dosyaları vardır (birkaç MB). Fooocus, modeller, LoRA'lar,
; FaceFusion, Node.js, Python ve FFmpeg kurulumun sonunda Model Yöneticisi tarafından resmi kaynaklarından indirilir.

#define AppName "Photo AI"
#ifndef AppVersion
  #define AppVersion "1.0.1"
#endif
#define AppPublisher "Selim Talha Çağlar"
#define AppURL "https://github.com/SelmTalha/PhotoAI"
#define AppExe "PhotoAI.exe"
#define ManagerExe "ModelManager\ModelManager.exe"
#define Art "installer-art\"

#if !FileExists(AddBackslash(SourcePath) + "installer-art\wizard-100.bmp")
  #error Sihirbaz görselleri yok. packaging\build_release.bat çalıştırın (ya da python packaging\make_art.py).
#endif
#if !FileExists(AddBackslash(SourcePath) + "..\dist\PhotoAI\PhotoAI.exe")
  #error dist\PhotoAI\PhotoAI.exe yok. packaging\build_release.bat çalıştırın.
#endif

[Setup]
AppId={{AED971CC-FDCB-4FDC-B92E-D0813FA625F3}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}/issues
AppUpdatesURL={#AppURL}/releases
AppCopyright=Copyright (c) 2026 {#AppPublisher} - MIT License
VersionInfoVersion={#AppVersion}
VersionInfoProductName={#AppName}
; Uygulama kendi klasörüne yazar (modeller, ayarlar): kullanıcı başına kurulur, yönetici izni gerekmez.
PrivilegesRequired=lowest
DefaultDirName={autopf}\PhotoAI
DefaultGroupName=Photo AI
DisableProgramGroupPage=yes
DisableDirPage=no
DisableWelcomePage=no
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
LicenseFile=..\LICENSE
SetupIconFile=..\assets\photo-ai.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
WizardStyle=modern dark includetitlebar
WizardSizePercent=110
WizardImageFile={#Art}wizard-100.bmp,{#Art}wizard-125.bmp,{#Art}wizard-150.bmp,{#Art}wizard-175.bmp,{#Art}wizard-200.bmp,{#Art}wizard-225.bmp,{#Art}wizard-250.bmp
WizardSmallImageFile={#Art}wizard-small-100.bmp,{#Art}wizard-small-125.bmp,{#Art}wizard-small-150.bmp,{#Art}wizard-small-175.bmp,{#Art}wizard-small-200.bmp,{#Art}wizard-small-225.bmp,{#Art}wizard-small-250.bmp
Compression=lzma2/ultra64
SolidCompression=yes
OutputDir=..\release
OutputBaseFilename=PhotoAI-Setup-{#AppVersion}
CloseApplications=yes
RestartApplications=no
ChangesAssociations=yes
ShowLanguageDialog=auto

[Languages]
Name: "turkish"; MessagesFile: "compiler:Languages\Turkish.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
turkish.WelcomeLabel2=Bu sihirbaz [name/ver] uygulamasını bilgisayarınıza kuracak.%n%nSeçtiğiniz bileşenler (Fooocus SDXL motoru, varsayılan model, standart LoRA'lar, FaceFusion) kurulumun sonunda resmi kaynaklarından indirilir. Tam kurulum yaklaşık 12 GB indirir; ilerleme ve günlük ayrı bir pencerede görünür.%n%nYerel görsel üretimi için NVIDIA ekran kartı önerilir.
english.WelcomeLabel2=This will install [name/ver] on your computer.%n%nThe components you pick (Fooocus SDXL engine, default model, standard LoRAs, FaceFusion) are downloaded from their official sources at the end of setup. A full install downloads about 12 GB; progress and a log are shown in a separate window.%n%nAn NVIDIA graphics card is recommended for local image generation.

[CustomMessages]
turkish.TypeFull=Tam kurulum (önerilen) — uygulama hemen görsel üretebilir
english.TypeFull=Full installation (recommended) — ready to generate right away
turkish.TypeCustom=Özel kurulum
english.TypeCustom=Custom installation
turkish.CompApp=Photo AI uygulaması ve Model Yöneticisi
english.CompApp=Photo AI app and Model Manager
turkish.CompFooocus=Fooocus SDXL motoru (yerel görsel üretimi · ~3,5 GB indirme)
english.CompFooocus=Fooocus SDXL engine (local image generation · ~3.5 GB download)
turkish.CompModel=Varsayılan model: Juggernaut XL v8 (6,6 GB)
english.CompModel=Default model: Juggernaut XL v8 (6.6 GB)
turkish.CompLoras=Standart LoRA'lar: Offset, LCM, Lightning, Hyper-SD (1,6 GB)
english.CompLoras=Standard LoRAs: Offset, LCM, Lightning, Hyper-SD (1.6 GB)
turkish.CompFaceFusion=FaceFusion ve varsayılan modeli (yüz bulma / yüz değiştirme · ~4 GB)
english.CompFaceFusion=FaceFusion and its default models (face detection / face swap · ~4 GB)
turkish.TaskDesktop=Masaüstüne kısayollar (Photo AI ve Model Yöneticisi)
english.TaskDesktop=Desktop shortcuts (Photo AI and Model Manager)
turkish.TaskAssoc=.pai proje dosyalarını Photo AI ile aç
english.TaskAssoc=Open .pai project files with Photo AI
turkish.Manager=PhotoAI Model Yöneticisi
english.Manager=PhotoAI Model Manager
turkish.ManagerComment=Modelleri indir, içe aktar, güncelle ve onar
english.ManagerComment=Download, import, update and repair models
turkish.Downloading=Seçilen bileşenler indirilip kuruluyor (ayrı pencerede ilerlemeyi izleyebilirsiniz)…
english.Downloading=Downloading and installing the selected components (see the progress window)…
turkish.Uninstall=Photo AI'ı kaldır
english.Uninstall=Uninstall Photo AI
turkish.ProjectType=Photo AI Projesi
english.ProjectType=Photo AI Project
turkish.OpenWith=Photo AI ile aç
english.OpenWith=Open with Photo AI
turkish.AskDeleteModels=İndirilen ve içe aktarılan modeller (models klasörü) ile Photo AI ayarlarınız da silinsin mi?%n%n%1%n%nHayır derseniz bunlar kalır ve yeniden kurduğunuzda tekrar indirilmez.
english.AskDeleteModels=Also delete the downloaded and imported models (models folder) and your Photo AI settings?%n%n%1%n%nChoose No to keep them so a reinstall does not download them again.

[Types]
Name: "full"; Description: "{cm:TypeFull}"
Name: "custom"; Description: "{cm:TypeCustom}"; Flags: iscustom

[Components]
Name: "app"; Description: "{cm:CompApp}"; Types: full custom; Flags: fixed
Name: "fooocus"; Description: "{cm:CompFooocus}"; Types: full; ExtraDiskSpaceRequired: 6500000000
Name: "fooocus\model"; Description: "{cm:CompModel}"; Types: full; ExtraDiskSpaceRequired: 7105348592
Name: "fooocus\loras"; Description: "{cm:CompLoras}"; Types: full; ExtraDiskSpaceRequired: 1624622468
Name: "facefusion"; Description: "{cm:CompFaceFusion}"; Types: full; ExtraDiskSpaceRequired: 7000000000

[Tasks]
Name: "desktopicons"; Description: "{cm:TaskDesktop}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "paiassoc"; Description: "{cm:TaskAssoc}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\dist\PhotoAI\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: app
Source: "..\LICENSE"; DestDir: "{app}"; DestName: "LICENSE.txt"; Flags: ignoreversion; Components: app

[InstallDelete]
; Önceki sürümün program dosyaları (modeller, motorlar ve ayarlar korunur).
Type: filesandordirs; Name: "{app}\ModelManager"
Type: filesandordirs; Name: "{app}\web\dist"
Type: filesandordirs; Name: "{app}\server\node_modules"

[Dirs]
Name: "{app}\models"; Flags: uninsneveruninstall
Name: "{app}\server\data"; Flags: uninsneveruninstall

[Icons]
Name: "{autoprograms}\Photo AI\Photo AI"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Comment: "Katmanlı yapay zekâ fotoğraf düzenleyici"
Name: "{autoprograms}\Photo AI\{cm:Manager}"; Filename: "{app}\{#ManagerExe}"; WorkingDir: "{app}"; Comment: "{cm:ManagerComment}"
Name: "{autoprograms}\Photo AI\{cm:Uninstall}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Photo AI"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Comment: "Katmanlı yapay zekâ fotoğraf düzenleyici"; Tasks: desktopicons
Name: "{autodesktop}\{cm:Manager}"; Filename: "{app}\{#ManagerExe}"; WorkingDir: "{app}"; Comment: "{cm:ManagerComment}"; Tasks: desktopicons

[Registry]
Root: HKCU; Subkey: "Software\Classes\.pai"; ValueType: string; ValueName: ""; ValueData: "PhotoAI.Project"; Flags: uninsdeletevalue; Tasks: paiassoc
Root: HKCU; Subkey: "Software\Classes\.pai"; ValueType: string; ValueName: "Content Type"; ValueData: "application/x-photo-ai-project"; Flags: uninsdeletevalue; Tasks: paiassoc
Root: HKCU; Subkey: "Software\Classes\.pai\OpenWithProgids"; ValueType: string; ValueName: "PhotoAI.Project"; ValueData: ""; Flags: uninsdeletevalue; Tasks: paiassoc
Root: HKCU; Subkey: "Software\Classes\PhotoAI.Project"; ValueType: string; ValueName: ""; ValueData: "{cm:ProjectType}"; Flags: uninsdeletekey; Tasks: paiassoc
Root: HKCU; Subkey: "Software\Classes\PhotoAI.Project\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\assets\photo-ai-project.ico"",0"; Tasks: paiassoc
Root: HKCU; Subkey: "Software\Classes\PhotoAI.Project\shell\open"; ValueType: string; ValueName: ""; ValueData: "{cm:OpenWith}"; Tasks: paiassoc
Root: HKCU; Subkey: "Software\Classes\PhotoAI.Project\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""; Tasks: paiassoc

[Run]
; Seçilen bileşenleri resmi kaynaklarından indirip kurar; ilerleme ve günlük Model Yöneticisi penceresinde görünür.
Filename: "{app}\{#ManagerExe}"; Parameters: "--setup --components ""{code:SetupComponents}""{code:AutoClose}"; WorkingDir: "{app}"; StatusMsg: "{cm:Downloading}"; Flags: waituntilterminated
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,Photo AI}"; WorkingDir: "{app}"; Flags: postinstall nowait skipifsilent

[UninstallRun]
; Açık kalan sunucu ve motorları (node, python) kapatır ki dosyalar silinebilsin.
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""Get-Process | Where-Object {{ $_.Path -and $_.Path.StartsWith('{app}\', 'OrdinalIgnoreCase') } | Stop-Process -Force -ErrorAction SilentlyContinue"""; Flags: runhidden waituntilterminated; RunOnceId: "PhotoAIStop"

[UninstallDelete]
; İndirilen motorlar ve çalışma zamanları her zaman kaldırılır; modeller ve ayarlar için kaldırıcı sorar.
Type: filesandordirs; Name: "{app}\engines"
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\.indirilenler"
Type: filesandordirs; Name: "{app}\logs"
Type: filesandordirs; Name: "{app}\server\node_modules"
Type: filesandordirs; Name: "{app}\server\__pycache__"
Type: dirifempty; Name: "{app}\server"
Type: dirifempty; Name: "{app}"

[Code]
function AutoClose(Param: String): String;
begin
  // Sessiz kurulumda ilerleme penceresi iş bitince kendiliğinden kapanır
  if WizardSilent then Result := ' --autoclose' else Result := '';
end;

function SetupComponents(Param: String): String;
begin
  Result := '';
  if WizardIsComponentSelected('fooocus') then Result := Result + 'fooocus,';
  if WizardIsComponentSelected('fooocus\model') then Result := Result + 'default_model,';
  if WizardIsComponentSelected('fooocus\loras') then Result := Result + 'standard_loras,';
  if WizardIsComponentSelected('facefusion') then Result := Result + 'facefusion,';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Models: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    Models := ExpandConstant('{app}\models');
    if DirExists(Models) or DirExists(ExpandConstant('{app}\server\data')) then
    begin
      if SuppressibleMsgBox(FmtMessage(CustomMessage('AskDeleteModels'), [Models]), mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES then
      begin
        DelTree(Models, True, True, True);
        DelTree(ExpandConstant('{app}\server\data'), True, True, True);
        DeleteFile(ExpandConstant('{app}\.env'));
      end;
    end;
    RemoveDir(ExpandConstant('{app}\server'));
    RemoveDir(ExpandConstant('{app}'));
  end;
end;
