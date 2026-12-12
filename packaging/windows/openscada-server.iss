; OpenSCADA server (and "station") installer — Inno Setup 6.
;
;   iscc /DAppVersion=0.1.0 /DStageDir=..\..\dist-win\stage /DOutDir=..\..\dist-win\out openscada-server.iss
;   add /DWithClient=<path to the OpenSCADA client setup .exe> for the station installer.
;
; Silent install (all optional):
;   OpenSCADA-Server-Setup.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /PORT=8080 /NETWORK=0 /FIREWALL=0
; The server runs as a Windows service (WinSW) under NT AUTHORITY\LocalService. Configuration,
; data and logs live in %ProgramData%\OpenSCADA and are never overwritten or removed by an
; update or an uninstall.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef StageDir
  #define StageDir "..\..\dist-win\stage"
#endif
#ifndef OutDir
  #define OutDir "..\..\dist-win\out"
#endif
#ifdef WithClient
  #define OutName "OpenSCADA-Station-Setup-" + AppVersion
#else
  #define OutName "OpenSCADA-Server-Setup-" + AppVersion
#endif

[Setup]
AppId={{6B0E5B1E-3C58-4F0B-9C5B-0B5C8F0E7A11}
AppName=OpenSCADA
AppVersion={#AppVersion}
AppPublisher=OpenSCADA contributors
AppPublisherURL=https://github.com/Installation-04/OpenSCADA
DefaultDirName={autopf}\OpenSCADA
DefaultGroupName=OpenSCADA
DisableProgramGroupPage=yes
OutputDir={#OutDir}
OutputBaseFilename={#OutName}
LicenseFile={#StageDir}\LICENSE.txt
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
UsePreviousAppDir=yes
CloseApplications=no
UninstallDisplayName=OpenSCADA
MinVersion=10.0

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "french"; MessagesFile: "compiler:Languages\French.isl"

[Components]
Name: "server"; Description: "OpenSCADA server (Windows service)"; Types: full compact custom; Flags: fixed
#ifdef WithClient
Name: "client"; Description: "OpenSCADA client (desktop window onto a server)"; Types: full
#endif

[Files]
Source: "{#StageDir}\node\*"; DestDir: "{app}\node"; Flags: recursesubdirs ignoreversion; Components: server
Source: "{#StageDir}\app\*"; DestDir: "{app}\app"; Flags: recursesubdirs ignoreversion; Components: server
Source: "{#StageDir}\openscada-service.exe"; DestDir: "{app}"; Flags: ignoreversion; Components: server
Source: "{#StageDir}\openscada-service.xml.in"; DestDir: "{app}"; Flags: ignoreversion; Components: server
Source: "{#StageDir}\openscada.cmd"; DestDir: "{app}"; Flags: ignoreversion; Components: server
Source: "{#StageDir}\LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion; Components: server
Source: "{#StageDir}\LICENSE-WinSW.txt"; DestDir: "{app}"; Flags: ignoreversion; Components: server
; Starter project: only when none exists, and kept on uninstall.
Source: "{#StageDir}\starter\*"; DestDir: "{commonappdata}\OpenSCADA\project"; Flags: recursesubdirs onlyifdoesntexist uninsneveruninstall; Components: server
#ifdef WithClient
Source: "{#WithClient}"; DestDir: "{tmp}"; DestName: "openscada-client-setup.exe"; Flags: deleteafterinstall; Components: client
#endif

[Dirs]
Name: "{commonappdata}\OpenSCADA"; Flags: uninsneveruninstall
Name: "{commonappdata}\OpenSCADA\project"; Flags: uninsneveruninstall
Name: "{commonappdata}\OpenSCADA\data"; Flags: uninsneveruninstall
Name: "{commonappdata}\OpenSCADA\logs"; Flags: uninsneveruninstall

[Icons]
Name: "{group}\Open OpenSCADA in the browser"; Filename: "{app}\OpenSCADA.url"; Components: server
Name: "{group}\Create administrator"; Filename: "{cmd}"; Parameters: "/k """"{app}\openscada.cmd"" user add ""{commonappdata}\OpenSCADA\project"" admin --role admin"""; Comment: "Creates (or adds) a user; the password is asked in the window"; Components: server
Name: "{group}\OpenSCADA command prompt"; Filename: "{cmd}"; Parameters: "/k cd /d ""{app}"" && echo Type: openscada validate ""{commonappdata}\OpenSCADA\project"""; Components: server
Name: "{group}\Project folder"; Filename: "{commonappdata}\OpenSCADA\project"; Components: server
Name: "{group}\Logs folder"; Filename: "{commonappdata}\OpenSCADA\logs"; Components: server

[INI]
Filename: "{app}\OpenSCADA.url"; Section: "InternetShortcut"; Key: "URL"; String: "{code:ServerUrl}"; Components: server

[Run]
#ifdef WithClient
Filename: "{tmp}\openscada-client-setup.exe"; Parameters: "/S"; StatusMsg: "Installing the OpenSCADA client..."; Flags: waituntilterminated; Components: client
#endif
Filename: "{cmd}"; Parameters: "/k """"{app}\openscada.cmd"" user add ""{commonappdata}\OpenSCADA\project"" admin --role admin"""; Description: "Create the administrator account now"; Flags: postinstall nowait skipifsilent unchecked; Components: server

[UninstallRun]
Filename: "{app}\openscada-service.exe"; Parameters: "stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopService"
Filename: "{app}\openscada-service.exe"; Parameters: "uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "UninstallService"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""OpenSCADA server"""; Flags: runhidden; RunOnceId: "DeleteFirewall"

[Code]
var
  OptionsPage: TInputOptionWizardPage;
  PortPage: TInputQueryWizardPage;

function IsPort(S: String): Boolean;
var N: Integer;
begin
  N := StrToIntDef(S, 0);
  Result := (N >= 1) and (N <= 65535);
end;

function PortValue: String;
begin
  Result := Trim(PortPage.Values[0]);
  if not IsPort(Result) then Result := '8080';
end;

function ServerUrl(Param: String): String;
begin
  Result := 'http://127.0.0.1:' + PortValue + '/';
end;

function NetworkAccess: Boolean;
begin
  Result := OptionsPage.Values[0];
end;

procedure InitializeWizard;
var DefPort: String; DefNet, DefFw: Boolean;
begin
  DefPort := GetPreviousData('Port', '8080');
  DefNet := GetPreviousData('Network', '0') = '1';
  DefFw := GetPreviousData('Firewall', '0') = '1';
  // Command-line values win (silent installs): /PORT= /NETWORK= /FIREWALL=
  DefPort := ExpandConstant('{param:PORT|' + DefPort + '}');
  if ExpandConstant('{param:NETWORK|' + IntToStr(Ord(DefNet)) + '}') = '1' then DefNet := True else DefNet := False;
  if ExpandConstant('{param:FIREWALL|' + IntToStr(Ord(DefFw)) + '}') = '1' then DefFw := True else DefFw := False;

  PortPage := CreateInputQueryPage(wpSelectComponents, 'Server settings', 'Which port should the server use?',
    'The web interface is served on this TCP port.');
  PortPage.Add('Port:', False);
  PortPage.Values[0] := DefPort;

  OptionsPage := CreateInputOptionPage(PortPage.ID, 'Network access', 'Who may connect?',
    'By default the server only accepts connections from this computer. Opening it to the network requires HTTPS: the service will refuse to start until server.tls (or a TLS reverse proxy with auth.secureCookies) is configured in the project. See docs/en/windows.md.',
    False, False);
  OptionsPage.Add('Listen on all network interfaces (default: this computer only)');
  OptionsPage.Add('Add a Windows Firewall rule for the port');
  OptionsPage.Values[0] := DefNet;
  OptionsPage.Values[1] := DefFw;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = PortPage.ID then
    if not IsPort(Trim(PortPage.Values[0])) then
    begin
      MsgBox('Enter a port between 1 and 65535.', mbError, MB_OK);
      Result := False;
    end;
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'Port', PortValue);
  if NetworkAccess then SetPreviousData(PreviousDataKey, 'Network', '1') else SetPreviousData(PreviousDataKey, 'Network', '0');
  if OptionsPage.Values[1] then SetPreviousData(PreviousDataKey, 'Firewall', '1') else SetPreviousData(PreviousDataKey, 'Firewall', '0');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var Rc: Integer; Svc: String;
begin
  Result := '';
  Svc := ExpandConstant('{app}\openscada-service.exe');
  if FileExists(Svc) then
  begin
    // Update: stop the service so that its files can be replaced.
    Exec(Svc, 'stop', '', SW_HIDE, ewWaitUntilTerminated, Rc);
    Sleep(1500);
  end;
end;

procedure WriteServiceXml;
var Tpl, Host: String; Xml: AnsiString;
begin
  if NetworkAccess then Host := '0.0.0.0' else Host := '127.0.0.1';
  if LoadStringFromFile(ExpandConstant('{app}\openscada-service.xml.in'), Xml) then
  begin
    Tpl := String(Xml);
    StringChangeEx(Tpl, '@HOST@', Host, True);
    StringChangeEx(Tpl, '@PORT@', PortValue, True);
    SaveStringToFile(ExpandConstant('{app}\openscada-service.xml'), AnsiString(Tpl), False);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var Rc: Integer; Svc, Data: String;
begin
  if CurStep = ssPostInstall then
  begin
    Svc := ExpandConstant('{app}\openscada-service.exe');
    Data := ExpandConstant('{commonappdata}\OpenSCADA');
    WriteServiceXml;
    // The service account may read/write only its own folder.
    Exec(ExpandConstant('{sys}\icacls.exe'), '"' + Data + '" /grant "NT AUTHORITY\LocalService:(OI)(CI)M" /T /Q', '', SW_HIDE, ewWaitUntilTerminated, Rc);
    Exec(ExpandConstant('{sys}\icacls.exe'), '"' + ExpandConstant('{app}') + '" /grant "NT AUTHORITY\LocalService:(OI)(CI)RX" /T /Q', '', SW_HIDE, ewWaitUntilTerminated, Rc);
    // (Re)register the service, run it as LocalService, start it.
    Exec(Svc, 'uninstall', '', SW_HIDE, ewWaitUntilTerminated, Rc);
    Exec(Svc, 'install', '', SW_HIDE, ewWaitUntilTerminated, Rc);
    Exec(ExpandConstant('{sys}\sc.exe'), 'config OpenSCADA obj= "NT AUTHORITY\LocalService"', '', SW_HIDE, ewWaitUntilTerminated, Rc);
    Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall delete rule name="OpenSCADA server"', '', SW_HIDE, ewWaitUntilTerminated, Rc);
    if OptionsPage.Values[1] then
      Exec(ExpandConstant('{sys}\netsh.exe'),
        'advfirewall firewall add rule name="OpenSCADA server" dir=in action=allow protocol=TCP localport=' + PortValue + ' program="' + ExpandConstant('{app}\node\node.exe') + '"',
        '', SW_HIDE, ewWaitUntilTerminated, Rc);
    Exec(Svc, 'start', '', SW_HIDE, ewWaitUntilTerminated, Rc);
  end;
end;
