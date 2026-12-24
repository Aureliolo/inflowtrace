export default {
  extends: 'stylelint-config-standard',
  rules: {
    // Moving rules to satisfy it would change which one wins the cascade.
    'no-descending-specificity': null,
    // Font family names keep the spelling their vendors use.
    'value-keyword-case': ['lower', { ignoreProperties: ['--f', '--mono'] }],
  },
};
