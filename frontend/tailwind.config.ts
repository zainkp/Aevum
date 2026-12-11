import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#FAF6EF',
        surface: '#FFFDF9',
        sunken: '#F3EEE4',
        border: '#E9E2D4',
        ink: '#172036',
        'ink-secondary': '#4A5468',
        'ink-tertiary': '#8A90A0',
        sage: '#7E9C84',
        'sage-deep': '#5F7F67',
        'sage-tint': '#E6EEE7',
        amber: '#C79A3B',
        'amber-tint': '#F6EBD0',
        clay: '#B5654F',
      },
      borderRadius: {
        control: '10px',
        card: '16px',
        full: '9999px',
      },
      spacing: {
        xs: '4px',
        sm: '8px',
        md: '16px',
        lg: '24px',
        card: '32px',
        section: '56px',
      },
      fontFamily: {
        display: ['"Fraunces"', 'Georgia', 'serif'],
        h1: ['"Fraunces"', 'Georgia', 'serif'],
        title: ['"Fraunces"', 'Georgia', 'serif'],
        body: ['"Inter"', 'system-ui', 'sans-serif'],
        label: ['"Inter"', 'system-ui', 'sans-serif'],
        caption: ['"Inter"', 'system-ui', 'sans-serif'],
      },
      fontSize: {
        'display-numeral': ['56px', { lineHeight: '64px', letterSpacing: '-0.02em', fontWeight: '400' }],
        'display-numeral-mobile': ['32px', { lineHeight: '40px', letterSpacing: '-0.01em', fontWeight: '400' }],
        h1: ['44px', { lineHeight: '52px', letterSpacing: '-0.02em', fontWeight: '400' }],
        'h1-mobile': ['32px', { lineHeight: '40px', letterSpacing: '-0.01em', fontWeight: '400' }],
        'section-title': ['22px', { lineHeight: '30px', letterSpacing: '-0.01em', fontWeight: '500' }],
        'card-title': ['17px', { lineHeight: '24px', letterSpacing: '0em', fontWeight: '500' }],
        body: ['15px', { lineHeight: '24px', letterSpacing: '0em', fontWeight: '400' }],
        'body-medium': ['15px', { lineHeight: '24px', letterSpacing: '0em', fontWeight: '500' }],
        label: ['14px', { lineHeight: '20px', letterSpacing: '0em', fontWeight: '500' }],
        caption: ['12px', { lineHeight: '16px', letterSpacing: '0.08em', fontWeight: '500' }],
      },
      boxShadow: {
        card: '0 1px 2px rgba(23, 32, 54, .04), 0 12px 32px -16px rgba(23, 32, 54, .10)',
      },
      transitionDuration: {
        'state-change': '150ms',
        'dial-draw': '1200ms',
      },
      transitionDelay: {
        'state-change': '0ms',
        'dial-draw': '0ms',
      },
      transitionTimingFunction: {
        'state-change': 'ease-out',
        'dial-draw': 'ease-out',
      },
    },
  },
  plugins: [],
};

export default config;
