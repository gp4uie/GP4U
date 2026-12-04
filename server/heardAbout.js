// "How did you hear about us?" on the booking form. The patient's own answer, so the practice can see which
// adverts and channels actually bring patients (no cookies or tracking needed). Only these values are stored.
const OPTIONS = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  google_search: 'Google search',
  google_ad: 'Google advert',
  friend_family: 'Friend or family',
  pharmacy: 'Pharmacy',
  returning: "I've used GP4U before",
  other: 'Other',
};

const clean = (v) => (Object.prototype.hasOwnProperty.call(OPTIONS, v) ? v : null);
const label = (v) => OPTIONS[v] || 'Not answered';

module.exports = { OPTIONS, clean, label };
