// What the compiler doesn't refuse by itself: `any`, and every way to claim a type without a check.
import ts from 'typescript-eslint';

const rules = Object.fromEntries([
    'no-explicit-any', 'no-unsafe-argument', 'no-unsafe-assignment', 'no-unsafe-call', 'no-unsafe-member-access', 'no-unsafe-return',
    'no-unsafe-declaration-merging', 'no-unsafe-enum-comparison', 'no-unsafe-function-type', 'no-unsafe-unary-minus',
    'no-non-null-assertion', 'no-confusing-non-null-assertion', 'no-wrapper-object-types', 'no-empty-object-type',
    'unbound-method', 'only-throw-error', 'restrict-plus-operands',
].map(rule => [`@typescript-eslint/${rule}`, 'error']));

export default ts.config({
    files: ['ts/**/*.ts'],
    plugins: {'@typescript-eslint': ts.plugin},
    languageOptions: {
        parser: ts.parser,
        parserOptions: {project: ['ts/tsconfig.json', 'ts/admin/tsconfig.json'], tsconfigRootDir: import.meta.dirname},
    },
    linterOptions: {reportUnusedDisableDirectives: 'error', noInlineConfig: true},
    rules: {
        ...rules,
        // `x as T` and `<T>x` (but `as const` is fine): check the value instead (common.ts).
        '@typescript-eslint/consistent-type-assertions': ['error', {assertionStyle: 'never'}],
        '@typescript-eslint/ban-ts-comment': ['error', {'ts-ignore': true, 'ts-expect-error': true, 'ts-nocheck': true, 'ts-check': false}],
        // querySelector<T>() takes our word for T; find() and findAll() look (common.ts).
        'no-restricted-syntax': ['error', {
            selector: 'CallExpression[typeArguments][callee.property.name=/^(querySelector|querySelectorAll|closest)$/]',
            message: 'Use find() or findAll() (common.ts), which check the kind of element.',
        }],
    },
});
