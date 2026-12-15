export const validBody = (over = {}) => ({
  deviceId: 'dev-1234567890abcdef',
  hero: { name: 'Маша', age: 5, gender: 'girl', hair: 'русые', traits: ['добрая', 'любопытная'], interests: 'динозавры, космос', friends: 'кот Мурзик', toy: 'заяц Тимка' },
  request: { topic: 'сегодня училась кататься на велосипеде', mood: 'calm', length: 'normal' },
  memory: { storySoFar: '', threads: [], friends: [], items: [] },
  episodeNumber: 1,
  ...over
});
