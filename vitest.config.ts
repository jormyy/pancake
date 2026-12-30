import { defineConfig } from 'vitest/config'
import path from 'path'
import babel from '@rolldown/plugin-babel'
import { reactCompilerPreset } from '@vitejs/plugin-react'

// Compile hooks and clock-dependent screens with the same React Compiler preset as vite.config.mts,
// so render-time clock bugs that memoization hides in uncompiled tests fail unit tests too.
const REACT_COMPILER_INCLUDE = /(?:^|\/)(?:hooks\/.*\.(?:ts|tsx)|app\/\(tabs\)\/index\.tsx|components\/(?:DaySelector|WeekOffNotice)\.tsx|components\/league\/(?:MockRoomsPanel|MyDeadlines)\.tsx|components\/players\/PlayerCompareSection\.tsx|components\/roster\/RosterItems\.tsx|components\/screens\/(?:modals\/(?:ClaimWeek|claim-player|draft-room|matchup|propose-trade|rookie-draft-room|team-roster)|tabs\/(?:roster|trades))\.tsx|components\/timeline\/TeamTimelineScreen\.tsx|components\/trades\/(?:PendingTradeRosterPlan|TradeReviewCancellation)\.tsx|components\/waivers\/WaiversSection\.tsx)$/

export default defineConfig({
    envDir: false,
    plugins: [babel({
        include: REACT_COMPILER_INCLUDE,
        exclude: /(?:^|\/)(?:tests|node_modules)\//,
        presets: [reactCompilerPreset()],
    })],
    test: {
        globals: true,
        setupFiles: ['tests/helpers/vector-icons-mock.ts', 'tests/helpers/dom-setup.ts'],
        environment: 'node',
        env: {
            EXPO_PUBLIC_API_URL: 'http://127.0.0.1:54321/functions/v1/api',
        },
        include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'core/tests/**/*.test.ts'],
        // DOM tests opt in per file with `// @vitest-environment happy-dom`.
        css: { include: [/\.module\.css$/], modules: { classNameStrategy: 'non-scoped' } },
    },
    resolve: {
        alias: {
            '@': path.resolve(__dirname, '.'),
        },
    },
})
