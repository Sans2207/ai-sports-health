"""菜谱抓取 / 食材 NLP 解析 Python sidecar（规格 §4.5）。

包结构：
  config.py    环境变量
  models.py    pydantic 数据模型
  parser.py    食材文本解析 + 单位换算
  scraper.py   菜谱网页抓取降级链
  nutrition.py 营养查询（USDA / Open Food Facts）
  importer.py  批量数据导入辅助
  main.py      FastAPI 入口
"""

__version__ = "0.1.0"
