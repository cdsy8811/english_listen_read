<template>
  <div class="page">
    <h2 class="page-title">课本</h2>
    <p class="page-desc">
      App 首页「当前课本」与课本选择页读取这里的目录；停用的课本不会下发给 App。
      正文（页面图 / PDF）由 <code>php artisan app:import-textbooks</code> 从抓取目录导入，导入后「正文」列显示已导入。
    </p>

    <BaseCrud ref="crudRef" :config="config">
      <template #column-pdf_url="{ row }">
        <el-link v-if="row.pdf_url" type="primary" :href="row.pdf_url" target="_blank">下载 PDF</el-link>
        <span v-else>-</span>
      </template>
    </BaseCrud>
  </div>
</template>

<script setup>
import { reactive, ref } from 'vue';
import BaseCrud from '@admin/components/BaseCrud/index.vue';

const crudRef = ref();

const toOptions = (items) => items.map(([value, label]) => ({ label, value }));

const stageOptions = [
  { label: '小学', value: 'primary' },
  { label: '初中', value: 'junior' },
  { label: '高中', value: 'senior' },
];

const gradeOptions = toOptions([
  [3, '三年级'], [4, '四年级'], [5, '五年级'], [6, '六年级'],
  [7, '七年级'], [8, '八年级'], [9, '九年级'],
  [10, '高一'], [11, '高二'], [12, '高三'],
]);

const publisherOptions = toOptions([
  ['人教版', '人教版'], ['外研版', '外研版'], ['译林版', '译林版'], ['北师大版', '北师大版'],
  ['冀教版', '冀教版'], ['湘少版', '湘少版'], ['沪教牛津版', '沪教牛津版'], ['闽教版', '闽教版'],
  ['教科版', '教科版'], ['仁爱版', '仁爱版'], ['鲁科版', '鲁科版'], ['陕旅版', '陕旅版'],
  ['重大版', '重大版'], ['川教版', '川教版'], ['广州版', '广州版'], ['深圳版', '深圳版'],
]);

const semesterOptions = toOptions([
  ['上册', '上册'], ['下册', '下册'], ['全一册', '全一册'],
]);

const stageDict = {
  primary: { label: '小学', type: 'success' },
  junior: { label: '初中', type: 'warning' },
  senior: { label: '高中', type: 'danger' },
};

const config = reactive({
  api: '/textbooks',
  createTitle: '新增课本',
  editTitle: '编辑课本',
  dialogWidth: '680px',
  actionWidth: 170,
  permissions: {
    add: 'textbook:add',
    edit: 'textbook:edit',
    remove: 'textbook:remove',
  },
  search: [
    { prop: 'stage', label: '学段', type: 'select', width: '120px', options: stageOptions },
    { prop: 'grade', label: '年级', type: 'select', width: '120px', options: gradeOptions },
    { prop: 'publisher', label: '出版社', type: 'select', width: '140px', options: publisherOptions, allowCreate: true },
    { prop: 'keyword', label: '名称', placeholder: '课本名称 / 出版社', width: '200px' },
  ],
  columns: [
    { prop: 'title', label: '课本名称', minWidth: 200 },
    { prop: 'stage', label: '学段', width: 90, type: 'tag', dict: stageDict },
    { prop: 'grade_label', label: '年级', width: 90 },
    { prop: 'publisher', label: '出版社', minWidth: 120, formatter: (row) => row.publisher || '-' },
    { prop: 'semester', label: '册次', width: 90, formatter: (row) => row.semester || '-' },
    {
      prop: 'published',
      label: '正文',
      width: 100,
      type: 'tag',
      dict: { 1: { label: '已导入', type: 'success' }, 0: { label: '仅目录', type: 'info' } },
    },
    { prop: 'page_count', label: '页数', width: 80, formatter: (row) => (row.page_count ? row.page_count : '-') },
    { prop: 'pdf_url', label: 'PDF', width: 100 },
    {
      prop: 'enabled',
      label: '状态',
      width: 90,
      type: 'tag',
      dict: { 1: { label: '启用', type: 'success' }, 0: { label: '停用', type: 'info' } },
    },
    { prop: 'sort', label: '排序', width: 80 },
    { prop: 'updated_at', label: '更新时间', minWidth: 150 },
  ],
  form: [
    { prop: 'title', label: '课本名称', span: 12, placeholder: '如 人教版 七年级上册' },
    {
      prop: 'stage',
      label: '学段',
      type: 'select',
      span: 12,
      options: stageOptions,
      default: 'primary',
    },
    {
      prop: 'grade',
      label: '年级',
      type: 'select',
      span: 12,
      options: gradeOptions,
      default: 3,
    },
    {
      prop: 'publisher',
      label: '出版社',
      type: 'select',
      span: 12,
      options: publisherOptions,
      allowCreate: true,
      placeholder: '选择或输入出版社 / 教材版本',
    },
    {
      prop: 'semester',
      label: '册次',
      type: 'select',
      span: 12,
      options: semesterOptions,
      allowCreate: true,
      default: '上册',
    },
    { prop: 'sort', label: '排序', type: 'number', span: 12, default: 0, hint: '同年级内数字小的排前面' },
    {
      prop: 'enabled',
      label: '启用',
      type: 'switch',
      span: 12,
      default: 1,
      hint: '停用后 App 不再显示该课本',
    },
    { prop: 'cover', label: '封面地址', span: 24, hint: '可留空；仅支持 http(s) 图片地址' },
  ],
  rules: {
    title: [{ required: true, message: '请输入课本名称', trigger: 'blur' }],
    stage: [{ required: true, message: '请选择学段', trigger: 'change' }],
    grade: [{ required: true, message: '请选择年级', trigger: 'change' }],
  },
});
</script>
