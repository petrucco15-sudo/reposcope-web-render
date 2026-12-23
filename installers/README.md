# Нативные установщики RepoScope Desktop (v2.1.0)

В этом каталоге находятся рецепты и скрипты сборки нативных пакетов и установщиков **RepoScope Desktop** для 5 операционных систем: **Windows**, **Debian/Ubuntu**, **Arch Linux**, **Fedora** и **macOS**.

Все готовые релизные файлы публикуются на странице [GitHub Releases](https://github.com/petrucco15-sudo/reposcope-web-render/releases/latest) вместе с единым файлом контрольных сумм `SHA256SUMS`.

## Список релизных артефактов

| Платформа | Имя файла в GitHub Releases | Тип пакета |
| --- | --- | --- |
| Windows (x64) | `RepoScope-Setup-Windows-x64.exe` | Установщик Inno Setup 6 (RU/EN, авто-ярлыки, деинсталлятор) |
| Debian / Ubuntu / Mint / Pop!_OS | `RepoScope-Debian-Ubuntu-amd64.deb` | Нативный пакет `.deb` (`apt`) |
| Arch Linux / CachyOS / Manjaro | `RepoScope-Arch-any.pkg.tar.zst` | Нативный пакет `pacman` (`makepkg`) |
| Fedora / RHEL / Nobara | `RepoScope-Fedora-noarch.rpm` | Нативный пакет `.rpm` (`dnf`) |
| macOS (Apple Silicon / Intel) | `RepoScope-macOS.dmg` | Образ `.dmg` с `RepoScope.app` |

---

## Быстрая установка

### Linux и macOS (универсальный скрипт)

Скрипт `installers/install.sh` автоматически определяет ОС/дистрибутив, скачивает подходящий пакет из GitHub Releases, проверяет SHA-256 по `SHA256SUMS` и устанавливает приложение через системный пакетный менеджер:

```bash
curl -fsSL https://raw.githubusercontent.com/petrucco15-sudo/reposcope-web-render/main/installers/install.sh | bash
```

Предварительный просмотр без установки (`--dry-run`):

```bash
bash installers/install.sh --dry-run
```

### Windows (PowerShell)

Скрипт `installers/windows/install.ps1` скачивает `RepoScope-Setup-Windows-x64.exe`, проверяет SHA-256 и запускает мастер установки (поддерживает `-Silent` и `-DryRun`):

```powershell
irm https://raw.githubusercontent.com/petrucco15-sudo/reposcope-web-render/main/installers/windows/install.ps1 | iex
```

Тихая установка без окон мастера:

```powershell
.\installers\windows\install.ps1 -Silent
```

---

## Ручная установка по платформам

### 1. Windows (`RepoScope-Setup-Windows-x64.exe`)

1. Скачайте `RepoScope-Setup-Windows-x64.exe` и сверьте хэш с `SHA256SUMS`:
   ```powershell
   (Get-FileHash .\RepoScope-Setup-Windows-x64.exe -Algorithm SHA256).Hash
   ```
2. Запустите установщик — мастер поддерживает русский и английский языки, установку для всех пользователей (`Program Files`) или только для текущего пользователя (без прав администратора), создание ярлыков в меню «Пуск» и на рабочем столе, а также чистое удаление через «Приложения и возможности».
3. Необязательно: токен GitHub можно сохранить в `%APPDATA%\RepoScope\.env` (`GITHUB_TOKEN=...`).

### 2. Debian / Ubuntu / Linux Mint / Pop!_OS (`RepoScope-Debian-Ubuntu-amd64.deb`)

```bash
sudo apt update
sudo apt install ./RepoScope-Debian-Ubuntu-amd64.deb
```

Запуск: из меню приложений (**RepoScope**) или командой `reposcope`.  
Удаление: `sudo apt remove reposcope`.

### 3. Arch Linux / CachyOS / Manjaro (`RepoScope-Arch-any.pkg.tar.zst`)

```bash
sudo pacman -U ./RepoScope-Arch-any.pkg.tar.zst
```

Запуск: из меню приложений (**RepoScope**) или командой `reposcope`.  
Удаление: `sudo pacman -R reposcope`.

### 4. Fedora / Nobara / RHEL (`RepoScope-Fedora-noarch.rpm`)

```bash
sudo dnf install ./RepoScope-Fedora-noarch.rpm
```

Запуск: из меню приложений (**RepoScope**) или командой `reposcope`.  
Удаление: `sudo dnf remove reposcope`.

### 5. macOS (`RepoScope-macOS.dmg`)

1. Откройте `RepoScope-macOS.dmg` и перетащите `RepoScope.app` в папку **Applications**.
2. При первом запуске неподписанной сборки: нажмите правой кнопкой по `RepoScope.app` → **Открыть** (Open).
3. Необязательно: токен GitHub можно сохранить в `~/Library/Application Support/RepoScope/.env`.

---

## Локальная сборка пакетов

Все скрипты сборки сохраняют готовые артефакты в `release-assets/` (каталог находится в `.gitignore`) и не оставляют временных файлов в репозитории.

### Debian / Ubuntu (`.deb`)

Работает на Debian/Ubuntu через `dpkg-deb`, а на других системах (например, Arch Linux) автоматически использует встроенный чистый Python-сборщик `installers/debian/build_deb.py`:

```bash
bash installers/debian/build-deb.sh
```

Результат: `release-assets/RepoScope-Debian-Ubuntu-amd64.deb`.

### Arch Linux (`.pkg.tar.zst`)

Требуется `makepkg` (пакет `base-devel`):

```bash
bash installers/arch/build-arch.sh
```

Результат: `release-assets/RepoScope-Arch-any.pkg.tar.zst`.

### Fedora (`.rpm`)

Требуется `rpmbuild` (пакет `rpm-build`):

```bash
bash installers/fedora/build-rpm.sh
```

Результат: `release-assets/RepoScope-Fedora-noarch.rpm`.

### Windows (`.exe`)

Требуются Python 3.12, PyInstaller и [Inno Setup 6](https://jrsoftware.org/isinfo.php) (`iscc` в `PATH`):

```powershell
python -m pip install -r desktop\requirements.txt pyinstaller
pyinstaller --noconfirm installers\windows\reposcope.spec
iscc installers\windows\reposcope.iss
```

Результат: `release-assets/RepoScope-Setup-Windows-x64.exe`.

### macOS (`.dmg`)

Выполняется на macOS (Python 3.12 + PyInstaller + системные `sips`, `iconutil`, `hdiutil`):

```bash
python3 -m pip install -r desktop/requirements.txt pyinstaller
bash installers/macos/build-dmg.sh
```

Результат: `release-assets/RepoScope-macOS.dmg`.

---

## Автоматическая сборка и публикация в GitHub Actions

Workflow `.github/workflows/desktop-release.yml` параллельно собирает пакеты для всех 5 платформ, пересобирает расширения браузеров (`python3 scripts/extension.py`), формирует единый `SHA256SUMS` и публикует релиз при пуше тега `v*` (например, `v2.1.0`) или ручном запуске `workflow_dispatch`.
