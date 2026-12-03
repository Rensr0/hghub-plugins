import DefaultTheme from 'vitepress/theme'
import ImportLinks from './components/ImportLinks.vue'
import './style.css'

export default {
  extends: DefaultTheme,
  enhance({ app }) {
    app.component('ImportLinks', ImportLinks)
  },
}
