<script setup>
import DefaultTheme from 'vitepress/theme'
import FirstVisitGate from './FirstVisitGate.vue'

const Layout = DefaultTheme.Layout
</script>

<template>
  <Layout />
  <FirstVisitGate />
</template>
