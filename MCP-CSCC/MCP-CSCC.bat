@echo off
setlocal EnableExtensions DisableDelayedExpansion
title MCP-CSCC - Boc tach khoi luong AutoCAD
chcp 65001 >nul
set "PYTHONUTF8=1"

set "HERE=%~dp0"
set "ROOT=%SystemDrive%\CSCC-CAD"
set "SYS=%SystemRoot%\System32"
set "PY=%ROOT%\engine\.venv\Scripts\python.exe"
set "ENGINE_ZIP=autocad-mcp-d8d537d.zip"
set "ENGINE_SHA=10287cf97ccdffa2d28d34fa200a52d364cb3dc185b18f55e1feef8e6f6f658c"
set "UV_URL=https://github.com/astral-sh/uv/releases/download/0.9.18/uv-x86_64-pc-windows-msvc.zip"
set "UV_SHA=28cbe5d30907a774bfe27a517a39b494ec6f7d3816bda8bbf6f9645490449182"

rem Moi thu nam gon trong ROOT, khong dung Python co san cua may.
set "UV_CACHE_DIR=%ROOT%\cache"
set "UV_PYTHON_INSTALL_DIR=%ROOT%\python"
set "UV_PYTHON_PREFERENCE=only-managed"
set "UV_PYTHON_INSTALL_BIN=0"
set "UV_PYTHON_INSTALL_REGISTRY=0"
set "UV_PROJECT_ENVIRONMENT=%ROOT%\engine\.venv"

if /i "%~1"=="install" goto install
if not "%~1"=="" echo Tham so khong dung: %~1& exit /b 2

:menu
echo.
echo ===== MCP-CSCC =====
echo  1. Cai dat / cap nhat
echo  2. Kiem tra ket noi
echo  3. Go ket (khi Claude bao RECONCILE_REQUIRED)
echo  4. Go cai dat
echo  0. Thoat
set "PICK="
set /p "PICK=Chon so roi Enter: "
if "%PICK%"=="1" goto install
if "%PICK%"=="2" set "CMD=check"& goto run
if "%PICK%"=="3" set "CMD=unlock"& goto run
if "%PICK%"=="4" goto uninstall
if "%PICK%"=="0" exit /b 0
goto menu

:run
if not exist "%PY%" echo Chua cai dat, chon 1 truoc.& goto menu
"%PY%" "%ROOT%\cscc_cad.py" %CMD%
goto menu

:install
if not exist "%HERE%%ENGINE_ZIP%" goto notextracted
for %%F in (cscc_cad.py boc_tach.py boc_tach.lsp) do if not exist "%HERE%%%F" goto notextracted
echo.
echo Hay thoat han Claude truoc (chuot phai bieu tuong o khay dong ho, chon Quit).
if "%~1"=="" pause
if not exist "%ROOT%" mkdir "%ROOT%"
if not exist "%ROOT%" goto failed

rem Chi tai khoan nay va quan tri vien duoc sua: day la ma se chay trong AutoCAD.
set "SID="
for /f "tokens=2 delims=," %%S in ('%SYS%\whoami.exe /user /fo csv /nh') do set "SID=%%~S"
if not "%SID:~0,4%"=="S-1-" echo Khong doc duoc ma tai khoan Windows.& goto failed
"%SYS%\icacls.exe" "%ROOT%" /inheritance:r /grant:r "*%SID%:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" >nul
if not "%errorlevel%"=="0" goto failed

echo [1/4] Tai uv...
if exist "%ROOT%\uv.exe" goto haveuv
"%SYS%\curl.exe" -fL --retry 3 -o "%ROOT%\uv.zip" "%UV_URL%"
if not "%errorlevel%"=="0" goto failed
call :verify "%ROOT%\uv.zip" %UV_SHA%
if not "%errorlevel%"=="0" goto failed
"%SYS%\tar.exe" -xf "%ROOT%\uv.zip" -C "%ROOT%" uv.exe
if not "%errorlevel%"=="0" goto failed
del "%ROOT%\uv.zip"
:haveuv

echo [2/4] Giai nen engine autocad-mcp...
call :verify "%HERE%%ENGINE_ZIP%" %ENGINE_SHA%
if not "%errorlevel%"=="0" goto failed
if not exist "%ROOT%\engine" mkdir "%ROOT%\engine"
"%SYS%\tar.exe" -xf "%HERE%%ENGINE_ZIP%" -C "%ROOT%\engine" --strip-components=1
if not "%errorlevel%"=="0" goto failed
copy /y "%HERE%cscc_cad.py" "%ROOT%\cscc_cad.py" >nul
if not "%errorlevel%"=="0" goto failed
copy /y "%HERE%boc_tach.py" "%ROOT%\boc_tach.py" >nul
if not "%errorlevel%"=="0" goto failed
copy /y "%HERE%boc_tach.lsp" "%ROOT%\boc_tach.lsp" >nul
if not "%errorlevel%"=="0" goto failed

echo [3/4] Cai Python va thu vien (lan dau mat vai phut)...
"%ROOT%\uv.exe" sync --frozen --no-dev --python 3.12 --project "%ROOT%\engine"
if not "%errorlevel%"=="0" goto failed
"%ROOT%\uv.exe" pip install --python "%PY%" openpyxl==3.1.5 et-xmlfile==2.0.0
if not "%errorlevel%"=="0" goto failed

echo [4/4] Dang ky voi Claude...
"%PY%" "%ROOT%\cscc_cad.py" install
if not "%errorlevel%"=="0" goto failed
if not "%~1"=="" exit /b 0
goto menu

:uninstall
if not exist "%ROOT%\cscc_cad.py" echo Chua cai dat.& goto menu
echo Hay thoat han Claude truoc. Se xoa thu muc %ROOT%. Ban ve khong bi dung toi.
set "SURE="
set /p "SURE=Go XOA roi Enter de tiep tuc: "
if /i not "%SURE%"=="XOA" goto menu
"%PY%" "%ROOT%\cscc_cad.py" uninstall
if not "%errorlevel%"=="0" goto failed
rd /s /q "%ROOT%"
if exist "%ROOT%" echo Con tep dang mo: thoat Claude roi xoa tay thu muc %ROOT%.
goto menu

:verify
"%SYS%\certutil.exe" -hashfile %1 SHA256 | "%SYS%\findstr.exe" /i /x "%~2" >nul
if "%errorlevel%"=="0" exit /b 0
echo Tep %~1 sai ma kiem tra SHA256, khong dung.
exit /b 1

:notextracted
echo Thieu tep: hay GIAI NEN ca file zip ra mot thu muc roi chay lai.
:failed
echo.
echo *** CHUA XONG. Chup man hinh nay gui lai de xem loi. ***
if "%~1"=="" pause
exit /b 1
