# Kokpit

[![CI](https://github.com/Aktenak/kokpit/actions/workflows/ci.yml/badge.svg)](https://github.com/Aktenak/kokpit/actions/workflows/ci.yml)

[English](#english) · [Türkçe](#türkçe)

![Kokpit: solda çalışma alanları, ortada soru soran bir Claude Code paneli, sağda iki terminal](docs/kokpit.jpg)

## Türkçe

Kokpit, yapay zekâ ajanlarıyla çalışanlar için bir Windows terminali. Birden çok Claude Code ve opencode oturumunu yan yana çalıştırır, hangisinin çalıştığını, hangisinin bittiğini ve hangisinin seni beklediğini gösterir.

**Erken sürüm (0.1).** Kurulum dosyası henüz yok, kaynak koddan çalışır. Arayüz yalnız Türkçe.

### Neler yapar?

- **Seni bekleyeni gösterir.** Soru soran ya da izin isteyen panelin çevresi turuncu yanar, sorusu kenar çubuğunda yazar.
- **Ekranı böler.** Sekmeyi sürükleyip bir panelin kenarına bırak ya da kısayolla böl.
- **Claude'u kendisi tanır.** Herhangi bir panele `claude` yazman yeter; çıkınca terminal açık kalır.
- **Git'i yanında tutar.** Dal, eklenen ve silinen satırlar kenar çubuğunda; değişen kod sağ panelde.
- **Kaldığın yerden açılır.** Bölmeler ve ajan konuşmaları geri gelir.

### Çalıştırma

Gerekenler: Windows 11, [Node.js 22+](https://nodejs.org), [PowerShell 7](https://aka.ms/powershell), Git. Ajanlar için [Claude Code](https://claude.com/claude-code) ve isteğe bağlı [opencode](https://opencode.ai).

```powershell
git clone https://github.com/Aktenak/kokpit.git
cd kokpit
npm install
npm start
```

### Kısayollar

| Kısayol | İş |
| --- | --- |
| `Ctrl+Shift+P` | Komut paleti (bütün komutlar burada) |
| `Ctrl+Shift+T` | Yeni çalışma alanı |
| `Ctrl+Shift+D` / `E` | Sağa / alta böl |
| `Ctrl+Shift+Boşluk` | Sıradaki bekleyen panele geç |
| `Ctrl+Shift+G` | Değişiklikler |
| `Ctrl+Shift+Enter` | Paneli büyüt |
| `Ctrl+Alt+Oklar` | Yandaki panele geç |

### Gizlilik

Kokpit'in kendi sunucusu, hesabı ya da kullanım takibi yok. Ajanların durumunu yalnız bu bilgisayarda (`127.0.0.1`) dinler. Açtığın ajanlar (Claude Code, opencode) kendi servislerine bağlanır ve onların koşulları geçerlidir.

### Bilinen sınırlar

- Claude Code'un klasöre güven sorusu "seni bekliyor" olarak işaretlenmez.
- opencode içinde `/new` ile açılan oturum izlenmez.
- Windows bildirimleri ve kopyala-yapıştır henüz ayrıntılı denenmedi.

Hata ya da öneri için [issue aç](https://github.com/Aktenak/kokpit/issues). Güvenlik sorunlarını [özel olarak bildir](https://github.com/Aktenak/kokpit/security/advisories/new).

---

## English

Kokpit ("cockpit" in Turkish) is a Windows terminal for people who work with AI agents. It runs several Claude Code and opencode sessions side by side and shows which one is working, which one is done and which one is waiting for you.

**Early version (0.1).** There is no installer yet, so it runs from source. The interface is Turkish only.

- **Shows who is waiting.** A pane that asks a question or needs permission gets an orange ring, and its question appears in the sidebar.
- **Splits the screen.** Drag a tab onto the edge of a pane, or use a shortcut.
- **Recognizes Claude on its own.** Type `claude` in any pane; the terminal stays open when you exit.
- **Keeps Git in view.** Branch and line counts in the sidebar, changed code in a side panel.
- **Reopens where you left off.** Splits and agent conversations come back.

### Run it

You need Windows 11, [Node.js 22+](https://nodejs.org), [PowerShell 7](https://aka.ms/powershell) and Git, plus [Claude Code](https://claude.com/claude-code) and optionally [opencode](https://opencode.ai).

```powershell
git clone https://github.com/Aktenak/kokpit.git
cd kokpit
npm install
npm start
```

`Ctrl+Shift+P` opens the command palette, which lists every command and its shortcut.

### Privacy

Kokpit has no server, account or usage tracking of its own. It listens for agent status only on this computer (`127.0.0.1`). The agents you open (Claude Code, opencode) connect to their own services under their own terms.

Kokpit is an independent project and is not affiliated with Anthropic or opencode.

## License

[MIT](LICENSE) © Aktenak
