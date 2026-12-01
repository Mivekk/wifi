/**
 * Creates the wi-sense validation survey as a Google Form with a linked response sheet.
 *
 * Usage:
 *   1. Open https://script.google.com -> New project.
 *   2. Paste this file, save, select `createSurvey`, click Run, approve the Google permissions.
 *   3. Open View -> Logs (Execution log): copy the "Share link" into the post.
 *
 * Questions are documented in ankieta-kolejarze.md.
 */
function createSurvey() {
  const form = FormApp.create('Alert o zablokowanym przejeździe — ankieta dla kolejarzy');
  form.setDescription(
    'Zespół hackathonowy buduje prototyp czujnika, który wykrywa pojazd lub człowieka ' +
    'uwięzionego na przejeździe kolejowym i wysyła maszyniście i dyżurnemu alert ze zdjęciem ' +
    'z kamery. Chcemy sprawdzić, czy to byłoby dla Was przydatne.\n\n' +
    'Ankieta jest anonimowa, zajmuje ok. 2 minuty. Wyniki publikujemy tylko zbiorczo.'
  );
  form.setCollectEmail(false);
  form.setLimitOneResponsePerUser(false); // true would force respondents to sign in to Google
  form.setProgressBar(true);
  form.setConfirmationMessage('Dziękujemy! Wyniki zbiorcze opublikujemy dziś wieczorem.');

  const single = (title, choices, required = true) =>
    form.addMultipleChoiceItem().setTitle(title).setChoiceValues(choices).setRequired(required);
  const multi = (title, choices, required = true) =>
    form.addCheckboxItem().setTitle(title).setChoiceValues(choices).setRequired(required);

  single('Kim jesteś?', [
    'Maszynista / pomocnik maszynisty',
    'Dyżurny ruchu / dyspozytor',
    'Dróżnik przejazdowy',
    'Inny pracownik kolei',
    'Nie pracuję na kolei',
  ]);
  single('Ile lat pracujesz w tej roli?', ['Mniej niż 2', '2–5', '6–15', 'Ponad 15'], false);
  single(
    'Ile razy w ostatnich 12 miesiącach widziałeś(-aś) pojazd lub osobę na przejeździe, gdy zbliżał się pociąg?',
    ['0', '1–2', '3–5', '6–10', 'Więcej niż 10']
  );
  single(
    'Ile razy w tym czasie musiałeś(-aś) z tego powodu hamować nagle lub awaryjnie?',
    ['0', '1–2', '3–5', 'Więcej niż 5', 'Nie dotyczy (nie prowadzę pociągów)']
  );
  multi('Na jakich przejazdach zdarza się to najczęściej?', [
    'Z rogatkami (kat. A/B)',
    'Tylko sygnalizacja świetlna (kat. C)',
    'Bez zabezpieczeń, tylko znaki (kat. D)',
    'Nie wiem',
  ]);
  form.addScaleItem()
    .setTitle('Jak przydatny byłby automatyczny alert „przejazd X zablokowany” ze zdjęciem z kamery, ' +
              'wysłany z wyprzedzeniem do maszynisty i dyżurnego?')
    .setBounds(1, 5)
    .setLabels('Bezużyteczny', 'Bardzo przydatny')
    .setRequired(true);
  single('Z jakim wyprzedzeniem alert musiałby dotrzeć, żeby był użyteczny?',
    ['Mniej niż 10 s', '10–30 s', '30–60 s', 'Ponad 60 s', 'Nie wiem']);
  single('Ile fałszywych alarmów na tydzień (na Twojej trasie / odcinku) byłbyś(-abyś) w stanie zaakceptować?',
    ['0', '1', '2–3', '4 lub więcej']);
  multi('Którędy alert powinien docierać?', [
    'Radiotelefon / GSM-R',
    'Ekran lub tablet w kabinie',
    'Aplikacja w telefonie służbowym',
    'System dyżurnego ruchu',
  ]).showOtherOption(true);
  single(
    'Gdyby wprowadzono obowiązkowe zwalnianie pociągów przed przejazdami — co wolisz?',
    [
      'Zwalnianie zawsze',
      'Alert tylko gdy przejazd jest zablokowany',
      'Oba razem',
      'Żadne z nich',
      'Nie mam zdania',
    ]
  );
  form.addParagraphTextItem()
    .setTitle('Uwagi, historie, co by nie zadziałało?')
    .setRequired(false);
  form.addTextItem()
    .setTitle('E-mail, jeśli zgadzasz się na krótki kontakt (opcjonalnie)')
    .setHelpText('Podanie adresu oznacza zgodę na kontakt wyłącznie w sprawie tego projektu.')
    .setRequired(false);

  const sheet = SpreadsheetApp.create('wi-sense — odpowiedzi ankiety kolejarze');
  form.setDestination(FormApp.DestinationType.SPREADSHEET, sheet.getId());

  // Newer Google Forms keep new forms unpublished until published explicitly.
  if (typeof form.setPublished === 'function') {
    form.setPublished(true);
  }

  Logger.log('Share link: ' + form.getPublishedUrl());
  Logger.log('Edit link:  ' + form.getEditUrl());
  Logger.log('Responses:  ' + sheet.getUrl());
}
