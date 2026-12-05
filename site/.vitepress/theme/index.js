import DefaultTheme from 'vitepress/theme'
import CustomLayout from './components/CustomLayout.vue'
import ImportLinks from './components/ImportLinks.vue'
import './style.css'

export default {
  extends: DefaultTheme,
  Layout: CustomLayout,
  enhance({ app }) {
    app.component('ImportLinks', ImportLinks)
  },
}
