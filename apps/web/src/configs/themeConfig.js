/*
 * Product copy of the Vuexy themeConfig. Only `templateName` is changed from the stock
 * theme; everything else is identical so the theme behaves exactly as shipped.
 *
 * Note: mode, skin, semiDark, layout and the various contentWidth values are stored in a
 * cookie, which takes priority over this file during local development.
 */
const themeConfig = {
  templateName: 'Vehicle Service',
  homePageUrl: '/home',
  settingsCookieName: 'vsp-settings',
  mode: 'system', // 'system', 'light', 'dark'
  skin: 'default', // 'default', 'bordered'
  semiDark: false, // true, false
  layout: 'vertical', // 'vertical', 'collapsed', 'horizontal'
  layoutPadding: 24, // Common padding for header, content, footer layout components (in px)
  compactContentWidth: 1440, // in px
  navbar: {
    type: 'fixed', // 'fixed', 'static'
    contentWidth: 'compact', // 'compact', 'wide'
    floating: true, //! true, false (This will not work in the Horizontal Layout)
    detached: true, //! true, false (This will not work in the Horizontal Layout or floating navbar is enabled)
    blur: true // true, false
  },
  contentWidth: 'compact', // 'compact', 'wide'
  footer: {
    type: 'static', // 'fixed', 'static'
    contentWidth: 'compact', // 'compact', 'wide'
    detached: true //! true, false (This will not work in the Horizontal Layout)
  },
  disableRipple: false // true, false
};

export default themeConfig;
