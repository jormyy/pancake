declare const __DEV__: boolean

declare const process: {
    env: {
        NODE_ENV?: 'development' | 'production' | 'test'
        EXPO_PUBLIC_API_URL?: string
        EXPO_PUBLIC_SUPABASE_URL?: string
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?: string
        EXPO_PUBLIC_PERF_SAMPLE_N?: string
    }
}
