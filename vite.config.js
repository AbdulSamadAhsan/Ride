import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import devDispatch from './scripts/dev-dispatch.mjs'

export default defineConfig({
  plugins: [react(), devDispatch],
  // Cache the airport catalog and React runtime independently of UI updates.
  build: {
    rolldownOptions: {
      output: { codeSplitting: { groups: [
        { name:'airports', test:/airport-centers\.mjs$/ },
        { name:'react', test:/node_modules\/(react|react-dom|scheduler)\// },
      ] } },
    },
  },
})
