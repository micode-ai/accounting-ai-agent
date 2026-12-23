---
slug: eksiegowy-ai-google-play
locale: pl
translationKey: eksiegowy-ai-google-play
title: "eKsięgowy AI w Google Play: aplikacja księgowa na Androida"
description: "Aplikacja księgowa eKsięgowy AI na Androida jest w Google Play. Jak ją zainstalować i co potrafi asystent AI: faktury wFirma, KSeF, paragony, terminy."
category: AI
tags: [aplikacja księgowa, android, google play, ksef, asystent ai]
publishedAt: 2026-12-16
updatedAt: 2026-12-23
author: Zespół eKsięgowy AI
status: published
---

# eKsięgowy AI w Google Play: aplikacja księgowa na Androida

**W skrócie:** eKsięgowy AI jest już dostępny jako aplikacja na Androida w sklepie Google Play (w Polsce). Instalujesz ją jak każdą inną aplikację, logujesz się tym samym kontem co w przeglądarce i masz te same dane: rozmowy, połączenie z wFirma, ustawienia KSeF i przypomnienia o terminach. Na iPhonie i komputerze korzystasz z wersji webowej na [eksiegowyai.pl](/).

Do tej pory z asystenta korzystało się głównie w przeglądarce i przez bota na Telegramie. Wiele osób pracuje jednak przede wszystkim na telefonie: zdjęcie paragonu robi się przy kasie, a o terminie VAT łatwo zapomnieć w biegu. Dlatego eKsięgowy AI ma teraz własną aplikację na Androida. Poniżej opisujemy, jak ją zainstalować, co potrafi i czym różnią się plany.

## Co nowego w Google Play?

Aplikacja nazywa się **eKsięgowy AI** i jest dostępna w Google Play w Polsce:

[eKsięgowy AI w Google Play](https://play.google.com/store/apps/details?id=pl.eksiegowyai.twa)

To ten sam asystent, który znasz z przeglądarki, opakowany w aplikację: ma własną ikonę na ekranie telefonu, otwiera się od razu w czacie, może wysyłać powiadomienia push i nie wymaga pamiętania adresu strony. Nowe funkcje pojawiają się jednocześnie w aplikacji i w wersji webowej, bo obie korzystają z tego samego serwisu.

Krótki film pokazujący aplikację: [eKsięgowy AI na YouTube](https://www.youtube.com/watch?v=uKOqEfGi138).

## Jak zainstalować aplikację?

Zainstalujesz ją z Google Play na telefonie z Androidem, a po otwarciu zalogujesz się tym samym kontem co na eksiegowyai.pl. Oto kolejne kroki:

1. Otwórz na telefonie [stronę aplikacji w Google Play](https://play.google.com/store/apps/details?id=pl.eksiegowyai.twa) albo wyszukaj w sklepie „eKsięgowy AI”.
2. Stuknij **Zainstaluj**. Aplikacja działa na Androidzie 7.0 i nowszym.
3. Otwórz aplikację i zaloguj się **tym samym kontem co na eksiegowyai.pl**: e-mailem i hasłem albo przyciskiem „Kontynuuj z Google”. Jeśli nie masz jeszcze konta, założysz je bezpośrednio w aplikacji.
4. Opcjonalnie włącz powiadomienia w profilu (sekcja **Powiadomienia push**). Aplikacja nie prosi o zgodę sama przy starcie, tylko wtedy, gdy klikniesz „Włącz powiadomienia”.

Dane są przypisane do konta, a nie do urządzenia. Rozmowa zaczęta na komputerze jest widoczna w telefonie i odwrotnie, a połączenia z wFirma i KSeF skonfigurowane w przeglądarce działają od razu w aplikacji.

## Co potrafi eKsięgowy AI w telefonie?

Asystenta obsługujesz zwykłym językiem, po polsku, angielsku lub rosyjsku. Odpowiada na podstawie danych z Twojego konta wFirma, KSeF i dokumentów, które mu przekażesz.

### Faktury wFirma i kontrahenci

Zapytasz o nieopłacone faktury, sprzedaż w danym miesiącu, wydatki czy dane kontrahenta. Kontrahenta znajdziesz po NIP i sprawdzisz na białej liście VAT. Do tego potrzebne jest połączenie z wFirma za pomocą Twoich własnych kluczy API ([jak je uzyskać](/guide/wfirma)).

![Zrzut ekranu aplikacji eKsięgowy AI: lista nieopłaconych faktur sprzedaży z wFirma w czacie](/blog/eksiegowy-ai-google-play/01-faktury-wfirma.webp "720x1280")

### KSeF: e-faktura, status i UPO

Wystawisz e-fakturę w Krajowym Systemie e-Faktur (przez wFirma albo bezpośrednio przez API KSeF), sprawdzisz jej status i pobierzesz UPO. Jak to wygląda krok po kroku, opisujemy w artykule [Jak wystawić fakturę w KSeF](/blog/jak-wystawic-fakture-ksef-krok-po-kroku).

### Paragon ze zdjęcia jako wydatek

Zrób zdjęcie paragonu lub faktury kosztowej i wyślij je w czacie. AI odczyta sprzedawcę, datę i kwoty, a Ty po sprawdzeniu danych dodasz dokument jako wydatek w wFirma jednym przyciskiem. Bez Twojego potwierdzenia nic nie trafia do księgowości. Więcej o tej funkcji: [OCR paragonów: zaksięguj wydatek](/blog/ocr-paragonow-telegram-zaksieguj-wydatek).

![Zrzut ekranu aplikacji eKsięgowy AI: dane odczytane ze zdjęcia paragonu i przycisk „Dodaj jako wydatek”](/blog/eksiegowy-ai-google-play/03-paragon.webp "720x1280")

### Terminy podatkowe i przypomnienia

Asystent zna ustawowe terminy VAT i JPK_V7, zaliczek na PIT i CIT, składek ZUS oraz PCC i uwzględnia przesunięcia, gdy termin wypada w weekend lub święto (termin przesuwa się wtedy na najbliższy dzień roboczy). Przypomnienia przychodzą jako powiadomienia push w telefonie i, jeśli połączysz konto z botem, na Telegramie. Termin oznaczysz jako zapłacony albo zrobiony, a przypomnienia o grupach podatków, które Cię nie dotyczą, wyłączysz. Szczegóły terminów VAT znajdziesz w [kalendarzu VAT i JPK_V7 na 2026](/blog/terminy-vat-jpk-v7-2026).

![Zrzut ekranu aplikacji eKsięgowy AI: najbliższe terminy podatkowe VAT, PIT, CIT i ZUS z listą przypomnień](/blog/eksiegowy-ai-google-play/04-terminy.webp "720x1280")

### Wynik firmy, płace i sprawozdania

- **Wynik roku:** zapytasz, ile firma zarobiła w tym roku. Asystent podaje przychody, koszty i wynik oraz mówi, z jakiego źródła pochodzą liczby (np. wgrany RZiS, KPiR z wFirma albo same dokumenty).
- **Kadry i płace:** listy płac, koszty wynagrodzeń i pasek wynagrodzenia w PDF do pobrania prosto z czatu.
- **Sprawozdania finansowe:** wgrasz e-sprawozdanie finansowe w XML (obecnie dla jednostek mikro) albo RZiS z wFirma i porównasz wyniki rok do roku.

### Praca zespołowa i głos

W ramach organizacji członkowie zespołu prowadzą wspólne rozmowy z asystentem, z rolami administratora i członka. To wygodne dla spółek i biur rachunkowych. Pytania możesz też dyktować głosem i odsłuchiwać odpowiedzi.

## Plan darmowy i Pro

Aplikację instalujesz bezpłatnie, a o zakresie możliwości decyduje plan na Twoim koncie.

- **Plan darmowy** działa z Twoim własnym kluczem API OpenAI (wtedy bez limitu wiadomości AI) i obejmuje 30 zapytań do wFirma miesięcznie.
- **Plan Pro** zawiera 500 wiadomości AI miesięcznie w cenie (bez własnego klucza), nielimitowane zapytania do wFirma i priorytetowe wsparcie.

Plan Pro kupisz bezpośrednio w aplikacji. Płacisz kartą przez Stripe, w ramach programu płatności alternatywnych Google dla Europejskiego Obszaru Gospodarczego. Subskrypcja jest przypisana do konta, więc obowiązuje również w przeglądarce. Jeśli w Twojej wersji aplikacji nie widzisz opcji zakupu, zaktualizuj ją w Google Play albo wykup plan na stronie [cennika](/pricing). Aktualne ceny również znajdziesz w cenniku.

## iPhone i komputer

Aplikacja w Google Play jest tylko na Androida. Na iPhonie, iPadzie i komputerze korzystasz z wersji webowej na [eksiegowyai.pl](/) w przeglądarce. Na iPhonie (iOS 16.4 lub nowszy) możesz w Safari wybrać **Udostępnij → Do ekranu początkowego** i otwierać serwis jak aplikację, z ikoną na ekranie i powiadomieniami push. Konto i dane są wszędzie te same.

## Bezpieczeństwo i usunięcie konta

Klucze dostępu do wFirma i KSeF przechowujemy w postaci zaszyfrowanej, a połączenie z serwisem jest szyfrowane. Konto usuniesz w każdej chwili samodzielnie: w aplikacji (w ustawieniach profilu) albo na stronie [usuwania konta](/delete-account). Przed usunięciem potwierdzasz operację adresem e-mail, a aktywna subskrypcja zostaje anulowana.

Pamiętaj, że asystent pomaga w codziennej pracy, ale nie zastępuje księgowego ani doradcy podatkowego. Decyzje podatkowe w nietypowych sprawach warto skonsultować.

## Najczęstsze pytania (FAQ)

### Czy aplikacja eKsięgowy AI jest darmowa?
Tak, aplikację instalujesz bezpłatnie z Google Play. Plan darmowy działa z Twoim własnym kluczem API OpenAI. Plan Pro z pakietem 500 wiadomości AI miesięcznie kupisz w aplikacji albo na stronie eksiegowyai.pl.

### Czy aplikacja działa na iPhonie?
Nie ma jej w App Store. Na iPhonie korzystasz z wersji webowej na eksiegowyai.pl, którą w Safari możesz dodać do ekranu początkowego i używać jak aplikacji.

### Czy dane w aplikacji są te same co w przeglądarce?
Tak. Logujesz się tym samym kontem, więc rozmowy, połączenie z wFirma, ustawienia KSeF, przypomnienia i subskrypcja są wspólne dla aplikacji i przeglądarki.

### Czy potrzebuję konta w wFirma?
Do pytań podatkowych i terminów nie. Konto wFirma z własnymi kluczami API jest potrzebne, żeby asystent pokazywał Twoje faktury i kontrahentów oraz dodawał wydatki z paragonów.

### Jak usunąć konto?
W aplikacji w ustawieniach profilu albo na stronie eksiegowyai.pl/delete-account. Potwierdzasz to adresem e-mail, a aktywna subskrypcja zostaje anulowana.

### Czy dostanę powiadomienia o terminach podatkowych?
Tak, jeśli włączysz powiadomienia push w profilu aplikacji. Przypomnienia możesz też otrzymywać na Telegramie po połączeniu konta z botem.

---

*Artykuł ma charakter informacyjny i nie stanowi porady podatkowej. W indywidualnych sprawach skonsultuj się z księgowym lub doradcą podatkowym. Stan na grudzień 2026.*
