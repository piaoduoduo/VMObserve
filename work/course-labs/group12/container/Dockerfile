# 华中科技大学操作系统课程《应用层实验－学生版》 · lab2/lab2_3/Dockerfile
# 课程示例，保留原程序。本项目已获使用和公开再分发授权，原权利归属见 NOTICE。
FROM hub.oepkgs.net/openeuler/openeuler:22.03-lts
RUN yum install -y gcc
WORKDIR /app
COPY hello.c /app/
RUN gcc -o hello hello.c
CMD ["/app/hello"]