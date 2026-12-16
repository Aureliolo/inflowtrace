module.exports = {
  extends: 'solhint:all',
  rules: {
    // The factory and deposit are the contract's own API. There is no interface to implement.
    'comprehensive-interface': 'off',
    // These are not Foundry tests.
    'foundry-test-functions': 'off',
    'foundry-test-function-naming': 'off',
    // Names on the returns of a two-line view or a bool that an interface fixes add nothing.
    'gas-named-return-values': 'off',
    // Solidity 0.8.30 accepts a constructor without a visibility keyword.
    'func-visibility': ['error', { ignoreConstructors: true }],
  },
};
